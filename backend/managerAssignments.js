function compileUsers(rows) {
  return rows.map(user => ({
    ...user,
    regexes: String(user.pattern)
      .split(/[,;]/)
      .map(pattern => pattern.trim())
      .filter(Boolean)
      .map(pattern => {
        try { return new RegExp(pattern, 'i'); }
        catch { return null; }
      })
      .filter(Boolean),
  }));
}

function findUser(text, users) {
  return users.find(user => user.regexes.some(regex => regex.test(String(text || '')))) || null;
}

async function loadAdvertCampaignAssignments(pool) {
  const { rows } = await pool.query(
    `SELECT campaign_id, cab_id, user_id FROM wb_advert_campaign_assignments`
  );
  const map = new Map();
  for (const { campaign_id, cab_id, user_id } of rows) {
    map.set(`${cab_id}:${campaign_id}`, user_id);
  }
  return map;
}

async function reassignStoredCampaigns(pool) {
  const { rows: userRows } = await pool.query(
    `SELECT id, pattern
     FROM users
     WHERE pattern IS NOT NULL AND pattern <> ''
     ORDER BY id`
  );
  const users = compileUsers(userRows);
  const usersById = new Map(users.map(u => [u.id, u]));

  // Ручные назначения имеют приоритет над паттерном.
  const manualAssignments = await loadAdvertCampaignAssignments(pool);

  const { rows: campaigns } = await pool.query(
    `SELECT DISTINCT campaign_id, campaign_name, cab_id
     FROM wb_advert_stats
     WHERE campaign_name IS NOT NULL`
  );

  const idsByUser = new Map(users.map(user => [user.id, []]));
  const cabsByUser = new Map(users.map(user => [user.id, []]));
  const unassigned = [];
  for (const { campaign_id: campaignId, campaign_name: name, cab_id: cabId } of campaigns) {
    const manualUserId = manualAssignments.get(`${cabId}:${campaignId}`);
    let user = null;
    if (manualUserId) {
      user = usersById.get(manualUserId);
    }
    if (!user) {
      user = findUser(name, users);
    }
    if (user) {
      idsByUser.get(user.id).push(campaignId);
      cabsByUser.get(user.id).push(cabId);
    } else {
      unassigned.push({ campaignId, cabId });
    }
  }

  const client = await pool.connect();
  let updated = 0;
  try {
    await client.query('BEGIN');
    for (const [userId, ids] of idsByUser) {
      if (!ids.length) continue;
      const cabIds = cabsByUser.get(userId);
      const result = await client.query(
        `UPDATE wb_advert_stats AS a
         SET user_id=$1, updated_at=NOW()
         FROM unnest($2::bigint[], $3::int[]) AS t(campaign_id, cab_id)
         WHERE a.campaign_id = t.campaign_id AND a.cab_id = t.cab_id
           AND a.user_id IS DISTINCT FROM $1`,
        [userId, ids, cabIds]
      );
      updated += result.rowCount;
    }
    if (unassigned.length) {
      const unIds = unassigned.map(x => x.campaignId);
      const unCabs = unassigned.map(x => x.cabId);
      const result = await client.query(
        `UPDATE wb_advert_stats AS a
         SET user_id=NULL, updated_at=NOW()
         FROM unnest($1::bigint[], $2::int[]) AS t(campaign_id, cab_id)
         WHERE a.campaign_id = t.campaign_id AND a.cab_id = t.cab_id
           AND a.user_id IS NOT NULL`,
        [unIds, unCabs]
      );
      updated += result.rowCount;
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return updated;
}

async function rebuildAdShareManagerSales(pool, options = {}) {
  const userId = options.userId || null;
  const dateFrom = options.dateFrom || null;
  const dateTo = options.dateTo || null;
  const cabId = options.cabId || null;
  const params = [userId, dateFrom, dateTo, cabId];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM wb_manager_sales
       WHERE source='ads_share'
         AND ($1::int IS NULL OR user_id=$1)
         AND ($2::date IS NULL OR date >= $2)
         AND ($3::date IS NULL OR date <= $3)
         AND ($4::int IS NULL OR cab_id=$4)`,
      params
    );
    const result = await client.query(
      `WITH manager_ads AS (
         SELECT cab_id, user_id, date, SUM(sum) AS ads
         FROM wb_advert_stats
         WHERE user_id IS NOT NULL
           AND ($1::int IS NULL OR user_id=$1)
           AND ($2::date IS NULL OR date >= $2)
           AND ($3::date IS NULL OR date <= $3)
           AND ($4::int IS NULL OR cab_id=$4)
         GROUP BY cab_id, user_id, date
       ),
       total_ads AS (
         SELECT cab_id, date, SUM(sum) AS ads
         FROM wb_advert_stats
         WHERE ($2::date IS NULL OR date >= $2)
           AND ($3::date IS NULL OR date <= $3)
           AND ($4::int IS NULL OR cab_id=$4)
         GROUP BY cab_id, date
       ),
       shares AS (
         SELECT ws.cab_id, ma.user_id, ws.date, ma.ads,
                ma.ads / NULLIF(ta.ads, 0) AS share,
                ws.rev, ws.cost, ws.comm, ws.cab_comm, ws.log_f, ws.log_r,
                0 AS ret
         FROM manager_ads ma
         JOIN total_ads ta ON ta.cab_id=ma.cab_id AND ta.date=ma.date
         JOIN wb_sales ws ON ws.cab_id=ma.cab_id AND ws.date=ma.date
         JOIN cabs c ON c.id=ma.cab_id
         WHERE ta.ads > 0
           AND NOT EXISTS (
             SELECT 1 FROM wb_manager_sales_detail d
             WHERE d.cab_id=ma.cab_id AND d.user_id=ma.user_id AND d.date=ma.date
           )
       ),
       metrics AS (
         SELECT cab_id, user_id, date,
                ROUND(rev * share, 2) AS rev,
                ROUND(ads, 2) AS ads,
                ROUND(cost * share, 2) AS cost,
                ROUND(comm * share, 2) AS comm,
                ROUND(cab_comm * share, 2) AS cab_comm,
                ROUND(log_f * share, 2) AS log_f,
                ROUND(log_r * share, 2) AS log_r,
                ROUND(ret * share, 2) AS ret
         FROM shares
       ),
       calculated AS (
         SELECT *,
                ROUND(rev - cost - ads - comm - cab_comm - log_f - log_r, 2) AS profit
         FROM metrics
       )
       INSERT INTO wb_manager_sales
         (cab_id, user_id, date, rev, ads, cost, comm, cab_comm, log_f, log_r,
          ret, profit, margin, drr, source, updated_at)
       SELECT cab_id, user_id, date, rev, ads, cost, comm, cab_comm, log_f, log_r,
              0 AS ret, profit,
              CASE WHEN rev > 0 THEN ROUND(profit / rev * 100, 2) ELSE 0 END,
              CASE WHEN rev > 0 THEN ROUND(ads / rev * 100, 2) ELSE 0 END,
              'ads_share', NOW()
       FROM calculated
       ON CONFLICT (cab_id, user_id, date) DO NOTHING
    `,
      params
    );
    await client.query('COMMIT');
    return result.rowCount;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function cleanupArticleManagerSales(pool) {
  // Удаляем article-атрибуции, которые нарушают привязку user_cabs.
  // Если для кабинета есть назначенные пользователи, оставляем только их.
  const salesRes = await pool.query(`
    DELETE FROM wb_manager_sales
    WHERE source = 'article'
      AND cab_id IS NOT NULL
      AND user_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM user_cabs uc WHERE uc.cab_id = wb_manager_sales.cab_id
      )
      AND user_id NOT IN (
        SELECT user_id FROM user_cabs uc WHERE uc.cab_id = wb_manager_sales.cab_id
      )
    RETURNING id
  `);
  const detailRes = await pool.query(`
    DELETE FROM wb_manager_sales_detail
    WHERE user_id IS NOT NULL
      AND cab_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM user_cabs uc WHERE uc.cab_id = wb_manager_sales_detail.cab_id
      )
      AND user_id NOT IN (
        SELECT user_id FROM user_cabs uc WHERE uc.cab_id = wb_manager_sales_detail.cab_id
      )
    RETURNING id
  `);
  return { salesDeleted: salesRes.rowCount, detailDeleted: detailRes.rowCount };
}

// Построить отчёт по менеджеру из детализации WB Partners.
// Выручка/заказы берутся из wb_partner_funnel_detail, расходы кабинета — из wb_sales,
// распределяются пропорционально выручке менеджера внутри кабинета.
async function buildManagerReportFromPartnerFunnel(pool, { userId, dateFrom, dateTo }) {
  const usersRes = await pool.query(
    `SELECT id, pattern FROM users WHERE pattern IS NOT NULL AND pattern <> '' AND ($1::int IS NULL OR id=$1)`,
    [userId]
  );
  const users = compileUsers(usersRes.rows);
  if (!users.length) return [];

  // Привязка пользователей к кабинетам: атрибуция действует только в разрешённых кабинетах.
  // Если для кабинета нет назначений — разрешаем всем пользователям (fallback для обратной совместимости).
  const cabsRes = await pool.query(
    `SELECT user_id, cab_id FROM user_cabs WHERE ($1::int IS NULL OR user_id=$1)`,
    [userId]
  );
  const userCabs = new Map();
  for (const { user_id, cab_id } of cabsRes.rows) {
    if (!userCabs.has(user_id)) userCabs.set(user_id, new Set());
    userCabs.get(user_id).add(cab_id);
  }
  const cabsWithAssignments = new Set(cabsRes.rows.map(r => r.cab_id));

  // Детализация за период (периоды, пересекающиеся с запрошенным диапазоном).
  const detailRes = await pool.query(
    `SELECT cab_id, vendor_code, name, subject_name, date_from, date_to,
            order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum
     FROM wb_partner_funnel_detail
     WHERE ($1::int IS NULL OR cab_id IN (SELECT cab_id FROM user_cabs WHERE user_id=$1))
       AND date_from <= $3 AND date_to >= $2`,
    [userId, dateFrom, dateTo]
  );

  // Матчим артикул на пользователя по паттерну с учётом user_cabs.
  const matched = [];
  for (const row of detailRes.rows) {
    const restricted = cabsWithAssignments.has(row.cab_id);
    for (const user of users) {
      if (restricted) {
        const allowed = userCabs.get(user.id);
        if (!allowed || !allowed.has(row.cab_id)) continue;
      }
      if (user.regexes.some(re => re.test(row.vendor_code))) {
        matched.push({ ...row, matchedUserId: user.id });
        break;
      }
    }
  }

  // Суммарная выручка/заказы по кабинету и пользователю за весь период.
  const byCabUser = new Map();
  for (const m of matched) {
    const key = `${m.cab_id}:${m.matchedUserId}`;
    if (!byCabUser.has(key)) {
      byCabUser.set(key, {
        cab_id: m.cab_id,
        user_id: m.matchedUserId,
        rev: 0,
        qty: 0,
        buyout: 0,
        buyout_count: 0,
        cancel: 0,
        cancel_count: 0,
      });
    }
    const g = byCabUser.get(key);
    g.rev += +m.order_sum || 0;
    g.qty += +m.order_count || 0;
    g.buyout += +m.buyout_sum || 0;
    g.buyout_count += +m.buyout_count || 0;
    g.cancel += +m.cancel_sum || 0;
    g.cancel_count += +m.cancel_count || 0;
  }

  // Расходы кабинета из wb_sales за период (реклама, себестоимость, комиссии, логистика и т.д.)
  const expensesRes = await pool.query(
    `SELECT cab_id,
            SUM(ads) AS ads, SUM(cost) AS cost, SUM(comm) AS comm,
            SUM(cab_comm) AS cab_comm, SUM(log_f) AS log_f, SUM(log_r) AS log_r,
            SUM(ret) AS ret, SUM(profit) AS profit
     FROM wb_sales
     WHERE date BETWEEN $1 AND $2
       AND ($3::int IS NULL OR cab_id=$3)
     GROUP BY cab_id`,
    [dateFrom, dateTo, userId ? null : null] // userId здесь не используется для фильтра кабинетов
  );
  const expensesByCab = new Map(expensesRes.rows.map(r => [r.cab_id, r]));

  // Общая выручка кабинета по всем пользователям (для пропорционального распределения расходов).
  const cabTotalRev = new Map();
  for (const g of byCabUser.values()) {
    cabTotalRev.set(g.cab_id, (cabTotalRev.get(g.cab_id) || 0) + g.rev);
  }

  const { rows: cabRows } = await pool.query(`SELECT id, name FROM cabs`);
  const cabNames = new Map(cabRows.map(r => [r.id, r.name]));

  const result = [];
  for (const g of byCabUser.values()) {
    const cabRev = cabTotalRev.get(g.cab_id) || 0;
    const e = expensesByCab.get(g.cab_id) || {};
    const share = cabRev > 0 ? g.rev / cabRev : 0;
    const ads = +(e.ads || 0) * share;
    const cost = +(e.cost || 0) * share;
    const comm = +(e.comm || 0) * share;
    const cab_comm = +(e.cab_comm || 0) * share;
    const log_f = +(e.log_f || 0) * share;
    const log_r = +(e.log_r || 0) * share;
    const ret = +(e.ret || 0) * share;
    const profit = g.rev - cost - ads - comm - cab_comm - log_f - log_r - ret;
    result.push({
      cab_id: g.cab_id,
      cab_name: cabNames.get(g.cab_id) || `Кабинет ${g.cab_id}`,
      user_id: g.user_id,
      date: dateFrom,
      rev: +g.rev.toFixed(2),
      qty: g.qty,
      ads: +ads.toFixed(2),
      cost: +cost.toFixed(2),
      comm: +comm.toFixed(2),
      cab_comm: +cab_comm.toFixed(2),
      log_f: +log_f.toFixed(2),
      log_r: +log_r.toFixed(2),
      ret: +ret.toFixed(2),
      profit: +profit.toFixed(2),
      margin: g.rev > 0 ? +(profit / g.rev * 100).toFixed(2) : 0,
      drr: g.rev > 0 ? +(ads / g.rev * 100).toFixed(2) : 0,
      buyout: +g.buyout.toFixed(2),
      buyout_count: g.buyout_count,
      cancel: +g.cancel.toFixed(2),
      cancel_count: g.cancel_count,
      source: 'partner_article',
    });
  }

  return result.sort((a, b) => String(a.cab_name).localeCompare(String(b.cab_name)));
}

async function buildManagerDetailFromPartnerFunnel(pool, { userId, dateFrom, dateTo }) {
  const usersRes = await pool.query(
    `SELECT id, pattern FROM users WHERE pattern IS NOT NULL AND pattern <> '' AND ($1::int IS NULL OR id=$1)`,
    [userId]
  );
  const users = compileUsers(usersRes.rows);
  if (!users.length) return [];

  const cabsRes = await pool.query(
    `SELECT user_id, cab_id FROM user_cabs WHERE ($1::int IS NULL OR user_id=$1)`,
    [userId]
  );
  const userCabs = new Map();
  for (const { user_id, cab_id } of cabsRes.rows) {
    if (!userCabs.has(user_id)) userCabs.set(user_id, new Set());
    userCabs.get(user_id).add(cab_id);
  }
  const cabsWithAssignments = new Set(cabsRes.rows.map(r => r.cab_id));

  const detailRes = await pool.query(
    `SELECT cab_id, vendor_code, name, subject_name, date_from, date_to,
            order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum
     FROM wb_partner_funnel_detail
     WHERE ($1::int IS NULL OR cab_id IN (SELECT cab_id FROM user_cabs WHERE user_id=$1))
       AND date_from <= $3 AND date_to >= $2`,
    [userId, dateFrom, dateTo]
  );

  const matched = [];
  for (const row of detailRes.rows) {
    const restricted = cabsWithAssignments.has(row.cab_id);
    for (const user of users) {
      if (restricted) {
        const allowed = userCabs.get(user.id);
        if (!allowed || !allowed.has(row.cab_id)) continue;
      }
      if (user.regexes.some(re => re.test(row.vendor_code))) {
        matched.push({ ...row, matchedUserId: user.id });
        break;
      }
    }
  }

  const { rows: cabRows } = await pool.query(`SELECT id, name FROM cabs`);
  const cabNames = new Map(cabRows.map(r => [r.id, r.name]));

  return matched.map(m => ({
    cab_id: m.cab_id,
    cab_name: cabNames.get(m.cab_id) || `Кабинет ${m.cab_id}`,
    user_id: m.matchedUserId,
    date: m.date_from,
    article: m.vendor_code,
    subject: m.subject_name,
    qty: +m.order_count || 0,
    rev: +m.order_sum || 0,
    cost: 0,
    comm: 0,
    ads: 0,
    profit: +m.order_sum || 0,
  })).sort((a, b) => String(a.cab_name).localeCompare(String(b.cab_name)) || String(a.article).localeCompare(String(b.article)));
}

// Синхронизировать wb_manager_sales / wb_manager_sales_detail из детализации WB Partners.
// Используется после парсера, чтобы отчёты по артикулам/категориям/менеджерам видели новые данные.
async function syncManagerSalesFromPartnerFunnel(pool, cabId, dateFrom, dateTo) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: userRows } = await client.query(
      `SELECT id, pattern FROM users WHERE pattern IS NOT NULL AND pattern <> ''`
    );
    const users = compileUsers(userRows);

    const { rows: cabUserRows } = await client.query(
      `SELECT user_id, cab_id FROM user_cabs WHERE cab_id=$1`,
      [cabId]
    );
    const userCabs = new Map();
    for (const { user_id, cab_id } of cabUserRows) {
      if (!userCabs.has(user_id)) userCabs.set(user_id, new Set());
      userCabs.get(user_id).add(cab_id);
    }
    const restricted = cabUserRows.length > 0;

    const { rows: details } = await client.query(
      `SELECT date_from, date_to, vendor_code, subject_name,
              order_count, order_sum
       FROM wb_partner_funnel_detail
       WHERE cab_id=$1 AND date_from <= $3 AND date_to >= $2`,
      [cabId, dateFrom, dateTo]
    );

    const byKey = new Map();
    const detailByKey = new Map();
    for (const d of details) {
      let matchedUser = null;
      for (const user of users) {
        if (restricted) {
          const allowed = userCabs.get(user.id);
          if (!allowed || !allowed.has(cabId)) continue;
        }
        if (user.regexes.some(re => re.test(d.vendor_code))) {
          matchedUser = user;
          break;
        }
      }
      if (!matchedUser) continue;

      const key = `${cabId}:${matchedUser.id}:${d.date_from}`;
      if (!byKey.has(key)) {
        byKey.set(key, { cab_id: cabId, user_id: matchedUser.id, date: d.date_from, rev: 0, qty: 0 });
      }
      const g = byKey.get(key);
      g.rev += +d.order_sum || 0;
      g.qty += +d.order_count || 0;

      const dkey = `${cabId}:${matchedUser.id}:${d.date_from}:${d.vendor_code}`;
      if (!detailByKey.has(dkey)) {
        detailByKey.set(dkey, { cab_id: cabId, user_id: matchedUser.id, date: d.date_from, article: d.vendor_code, subject: d.subject_name, qty: 0, rev: 0, cost: 0, comm: 0, ads: 0, profit: 0 });
      }
      const dd = detailByKey.get(dkey);
      dd.qty += +d.order_count || 0;
      dd.rev += +d.order_sum || 0;
    }

    // Удаляем старые article-записи за этот период.
    await client.query(
      `DELETE FROM wb_manager_sales WHERE source='article' AND cab_id=$1 AND date BETWEEN $2 AND $3`,
      [cabId, dateFrom, dateTo]
    );
    await client.query(
      `DELETE FROM wb_manager_sales_detail WHERE cab_id=$1 AND date BETWEEN $2 AND $3`,
      [cabId, dateFrom, dateTo]
    );

    if (!byKey.size) {
      await client.query('COMMIT');
      return { sales: 0, details: 0 };
    }

    // Расходы кабинета из wb_sales за весь период — распределяем по выручке.
    const { rows: salesRows } = await client.query(
      `SELECT SUM(ads) AS ads, SUM(cost) AS cost, SUM(comm) AS comm,
              SUM(cab_comm) AS cab_comm, SUM(log_f) AS log_f, SUM(log_r) AS log_r,
              SUM(ret) AS ret
       FROM wb_sales WHERE cab_id=$1 AND date BETWEEN $2 AND $3`,
      [cabId, dateFrom, dateTo]
    );
    const s = salesRows[0] || {};
    const cabRevTotal = [...byKey.values()].reduce((sum, g) => sum + g.rev, 0);

    for (const g of byKey.values()) {
      const share = cabRevTotal > 0 ? g.rev / cabRevTotal : 0;
      const ads = +((+s.ads || 0) * share).toFixed(2);
      const cost = +((+s.cost || 0) * share).toFixed(2);
      const comm = +((+s.comm || 0) * share).toFixed(2);
      const cabComm = +((+s.cab_comm || 0) * share).toFixed(2);
      const logF = +((+s.log_f || 0) * share).toFixed(2);
      const logR = +((+s.log_r || 0) * share).toFixed(2);
      const ret = +((+s.ret || 0) * share).toFixed(2);
      const profit = +(g.rev - cost - ads - comm - cabComm - logF - logR - ret).toFixed(2);
      const margin = g.rev > 0 ? +(profit / g.rev * 100).toFixed(2) : 0;
      const drr = g.rev > 0 ? +(ads / g.rev * 100).toFixed(2) : 0;

      await client.query(
        `INSERT INTO wb_manager_sales
         (cab_id, user_id, date, rev, ads, cost, comm, cab_comm, log_f, log_r, ret, profit, margin, drr, source, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'article',NOW())
         ON CONFLICT (cab_id, user_id, date) DO UPDATE SET
           rev=$4, ads=$5, cost=$6, comm=$7, cab_comm=$8, log_f=$9, log_r=$10, ret=$11,
           profit=$12, margin=$13, drr=$14, source='article', updated_at=NOW()`,
        [g.cab_id, g.user_id, g.date, g.rev, ads, cost, comm, cabComm, logF, logR, ret, profit, margin, drr]
      );
    }

    // Распределяем расходы детализации пропорционально выручке артикула внутри (cab,user,date).
    for (const g of byKey.values()) {
      const dds = [...detailByKey.values()].filter(dd => dd.cab_id === g.cab_id && dd.user_id === g.user_id && dd.date === g.date);
      const detailRev = dds.reduce((sum, dd) => sum + dd.rev, 0);
      if (!detailRev) continue;
      const s2 = salesRows[0] || {};
      const share = cabRevTotal > 0 ? g.rev / cabRevTotal : 0;
      const cost = +((+s2.cost || 0) * share).toFixed(2);
      const comm = +((+s2.comm || 0) * share).toFixed(2);
      const ads = +((+s2.ads || 0) * share).toFixed(2);
      for (const dd of dds) {
        const dshare = detailRev > 0 ? dd.rev / detailRev : 0;
        dd.cost = +(cost * dshare).toFixed(2);
        dd.comm = +(comm * dshare).toFixed(2);
        dd.ads = +(ads * dshare).toFixed(2);
        dd.profit = +(dd.rev - dd.cost - dd.comm - dd.ads).toFixed(2);
      }
    }

    for (const dd of detailByKey.values()) {
      await client.query(
        `INSERT INTO wb_manager_sales_detail
         (cab_id, user_id, date, article, subject, qty, rev, cost, comm, ads, profit, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
         ON CONFLICT (cab_id, COALESCE(user_id,-1), date, article) DO UPDATE SET
           subject=$5, qty=$6, rev=$7, cost=$8, comm=$9, ads=$10, profit=$11, updated_at=NOW()`,
        [dd.cab_id, dd.user_id, dd.date, dd.article, dd.subject, dd.qty, dd.rev, dd.cost, dd.comm, dd.ads, dd.profit]
      );
    }

    await client.query('COMMIT');
    return { sales: byKey.size, details: detailByKey.size };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function refreshStoredManagerAssignments(pool, options = {}) {
  const cleaned = await cleanupArticleManagerSales(pool);
  const campaigns = await reassignStoredCampaigns(pool);
  const sales = await rebuildAdShareManagerSales(pool, options);
  return { ...cleaned, campaigns, sales };
}

module.exports = {
  reassignStoredCampaigns,
  rebuildAdShareManagerSales,
  refreshStoredManagerAssignments,
  cleanupArticleManagerSales,
  loadAdvertCampaignAssignments,
  buildManagerReportFromPartnerFunnel,
  buildManagerDetailFromPartnerFunnel,
  syncManagerSalesFromPartnerFunnel,
};
