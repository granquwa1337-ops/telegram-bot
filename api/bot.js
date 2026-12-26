
const { neon } = require("@neondatabase/serverless");

const INITIAL_DEBT = 15800;
const INITIAL_RESERVE = 6500;
const INITIAL_CLS = 0;
const DEFAULT_GOAL = 1500000;

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(200).send("Bot is running");
  }

  const secret = process.env.WEBHOOK_SECRET;
  const owner = process.env.OWNER_ID;

  if (
    !secret ||
    !owner ||
    req.headers["x-telegram-bot-api-secret-token"] !== secret
  ) {
    return res.status(403).end();
  }

  const message = req.body?.message;

  if (
    !message?.text ||
    message.chat?.type !== "private" ||
    String(message.from?.id) !== owner
  ) {
    return res.status(200).end();
  }

  const text = message.text.trim();
  const updateId = req.body.update_id;
  const format = n => Number(n).toLocaleString("ru-RU");
  const money = n => `${format(n)} ₽`;

  let reply;

  try {
    const sql = neon(process.env.DATABASE_URL);

    await sql`
      CREATE TABLE IF NOT EXISTS transactions (
        id BIGSERIAL PRIMARY KEY,
        update_id BIGINT UNIQUE NOT NULL,
        amount NUMERIC(14,2) NOT NULL,
        category TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;

    await sql`
      ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'normal'
    `;

    await sql`
      ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS undone_by BIGINT UNIQUE
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS money_settings (
        key TEXT PRIMARY KEY,
        value NUMERIC(14,2) NOT NULL
      )
    `;

    await sql`
      INSERT INTO money_settings (key, value)
      VALUES ('cls_goal', ${DEFAULT_GOAL})
      ON CONFLICT (key) DO NOTHING
    `;

    async function getFunds() {
      const rows = await sql`
        SELECT
          COALESCE(SUM(amount)
            FILTER (WHERE kind = 'debt'), 0) AS debt,
          COALESCE(SUM(amount)
            FILTER (WHERE kind = 'reserve'), 0) AS reserve,
          COALESCE(SUM(amount)
            FILTER (WHERE kind = 'cls'), 0) AS cls
        FROM transactions
        WHERE undone_by IS NULL
      `;

      const goals = await sql`
        SELECT value FROM money_settings
        WHERE key = 'cls_goal'
      `;

      return {
        debt: INITIAL_DEBT + Number(rows[0].debt),
        reserve: INITIAL_RESERVE - Number(rows[0].reserve),
        cls: INITIAL_CLS - Number(rows[0].cls),
        goal: Number(goals[0].value)
      };
    }

    async function getReport(period) {
      const rows = await sql`
        SELECT
          COALESCE(SUM(amount)
            FILTER (
              WHERE amount > 0 AND kind = 'normal'
            ), 0) AS income,

          COALESCE(-SUM(amount)
            FILTER (
              WHERE amount < 0
              AND kind IN ('normal', 'debt')
            ), 0) AS expenses,

          COALESCE(-SUM(amount)
            FILTER (WHERE kind = 'reserve'), 0) AS reserve,

          COALESCE(-SUM(amount)
            FILTER (WHERE kind = 'cls'), 0) AS cls,

          COALESCE(SUM(amount), 0) AS balance

        FROM transactions

        WHERE undone_by IS NULL AND (
          ${period} = 'all'

          OR (
            ${period} = 'today'
            AND (created_at AT TIME ZONE 'Europe/Moscow')::date
              = (NOW() AT TIME ZONE 'Europe/Moscow')::date
          )

          OR (
            ${period} = 'week'
            AND DATE_TRUNC(
              'week', created_at AT TIME ZONE 'Europe/Moscow'
            ) = DATE_TRUNC(
              'week', NOW() AT TIME ZONE 'Europe/Moscow'
            )
          )

          OR (
            ${period} = 'month'
            AND DATE_TRUNC(
              'month', created_at AT TIME ZONE 'Europe/Moscow'
            ) = DATE_TRUNC(
              'month', NOW() AT TIME ZONE 'Europe/Moscow'
            )
          )
        )
      `;

      return rows[0];
    }

    function reportText(r, title) {
      return [
        title,
        "",
        `💵 Доходы: ${money(r.income)}`,
        `💸 Расходы: ${money(r.expenses)}`,
        `🛡 В резерв: ${money(r.reserve)}`,
        `🚘 На Mercedes: ${money(r.cls)}`,
        "",
        `💰 Изменение свободных денег: ${money(r.balance)}`
      ].join("\n");
    }

    if (text === "/start" || text === "/help") {

      reply = [
        "💰 MyMoney AI 2.0",
        "🔐 Доступ только для владельца",
        "",
        "📝 Запись операций:",
        "+12000 стрижки",
        "+6400 академия",
        "-800 еда",
        "-500 транспорт",
        "",
        "💳 Долг партнёру:",
        "-2000 долг",
        "",
        "🛡 Финансовая подушка:",
        "-3000 резерв — пополнить",
        "+1000 резерв — забрать",
        "",
        "🚘 Mercedes CLS:",
        "-5000 cls — отложить",
        "+1000 cls — забрать",
        "/goal 1500000 — изменить цель",
        "",
        "📊 Команды:",
        "/balance — общий баланс",
        "/today — сегодня",
        "/week — текущая неделя",
        "/month — текущий месяц",
        "/debt — долг партнёру",
        "/reserve — финансовая подушка",
        "/cls — накопления на машину",
        "/history — последние 10 операций",
        "/undo — отменить последнюю операцию",
        "/report — полная сводка",
        "/help — помощь"
      ].join("\n");

    } else if (
      ["/balance", "/today", "/week", "/month"].includes(text)
    ) {

      const periods = {
        "/balance": "all",
        "/today": "today",
        "/week": "week",
        "/month": "month"
      };

      const titles = {
        "/balance": "📊 Общий отчёт",
        "/today": "📅 Отчёт за сегодня",
        "/week": "📅 Отчёт за неделю",
        "/month": "📅 Отчёт за месяц"
      };

      const r = await getReport(periods[text]);
      reply = reportText(r, titles[text]);

    } else if (text === "/debt") {

      const f = await getFunds();
      const paid = INITIAL_DEBT - f.debt;
      const percent = Math.min(
        100, Math.max(0, Math.round(paid / INITIAL_DEBT * 100))
      );

      reply = [
        "💳 Долг партнёру",
        "",
        `Начальный долг: ${money(INITIAL_DEBT)}`,
        `Погашено: ${money(paid)}`,
        `Осталось: ${money(f.debt)}`,
        `Прогресс: ${percent}%`,
        "",
        f.debt === 0
          ? "🎉 Долг полностью закрыт!"
          : "Для погашения: -2000 долг"
      ].join("\n");

    } else if (text === "/reserve") {

      const f = await getFunds();

      reply = [
        "🛡 Финансовая подушка",
        "",
        `Накоплено: ${money(f.reserve)}`,
        `Начальная сумма: ${money(INITIAL_RESERVE)}`,
        `Изменение: ${money(f.reserve - INITIAL_RESERVE)}`,
        "",
        "Пополнить: -3000 резерв",
        "Забрать: +1000 резерв"
      ].join("\n");

    } else if (text === "/cls") {

      const f = await getFunds();
      const percent = Math.min(100, f.cls / f.goal * 100);
      const blocks = Math.floor(percent / 10);

      reply = [
        "🚘 Mercedes CLS C218",
        "",
        `Цель: ${money(f.goal)}`,
        `Накоплено: ${money(f.cls)}`,
        `Осталось: ${money(Math.max(0, f.goal - f.cls))}`,
        "",
        "🟩".repeat(blocks) + "⬜".repeat(10 - blocks),
        `${percent.toFixed(2)}%`,
        "",
        "Пополнить: -5000 cls"
      ].join("\n");

    } else if (text.startsWith("/goal ")) {

      const match = text.match(/^\/goal\s+(\d{1,10})$/);
      const goal = match ? Number(match[1]) : 0;

      if (goal <= 0) {
        reply = "Пример: /goal 1500000";
      } else {
        await sql`
          UPDATE money_settings
          SET value = ${goal}
          WHERE key = 'cls_goal'
        `;

        reply = `🚘 Новая цель: ${money(goal)}`;
      }

    } else if (text === "/history") {

      const rows = await sql`
        SELECT id, amount, category, created_at
        FROM transactions
        WHERE undone_by IS NULL
        ORDER BY id DESC
        LIMIT 10
      `;

      reply = rows.length
        ? [
            "📜 Последние операции",
            "",
            ...rows.map(r => {
              const date = new Date(r.created_at)
                .toLocaleString("ru-RU", {
                  timeZone: "Europe/Moscow",
                  day: "2-digit",
                  month: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit"
                });

              const sign = Number(r.amount) > 0 ? "+" : "";

              return `${date} | ${sign}${money(r.amount)} — ${r.category}`;
            })
          ].join("\n")
        : "Операций пока нет.";

    } else if (text === "/undo") {

      const rows = await sql`
        UPDATE transactions
        SET undone_by = ${updateId}
        WHERE id = (
          SELECT id FROM transactions
          WHERE undone_by IS NULL
          ORDER BY id DESC
          LIMIT 1
        )
        AND undone_by IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM transactions
          WHERE undone_by = ${updateId}
        )
        RETURNING amount, category
      `;

      reply = rows.length
        ? [
            "↩️ Последняя операция отменена",
            "",
            `Сумма: ${money(rows[0].amount)}`,
            `Категория: ${rows[0].category}`
          ].join("\n")
        : "Нет операции для отмены или она уже отменена.";


    } else if (text === "/audit") {

      const rows = await sql`
        SELECT amount, kind
        FROM transactions
        WHERE undone_by IS NULL
      `;

      let income = 0;
      let expenses = 0;
      let reserve = 0;
      let cls = 0;
      let debt = 0;
      let balance = 0;

      for (const row of rows) {
        const a = Math.round(Number(row.amount) * 100);
        balance += a;

        if (row.kind === "normal") {
          if (a > 0) income += a;
          else expenses -= a;
        }

        if (row.kind === "debt") {
          debt -= a;
          expenses -= a;
        }

        if (row.kind === "reserve") reserve -= a;
        if (row.kind === "cls") cls -= a;
      }

      const r = await getReport("all");
      const f = await getFunds();
      const cents = n => Math.round(Number(n) * 100);

      const valid =
        income === cents(r.income) &&
        expenses === cents(r.expenses) &&
        balance === cents(r.balance) &&
        reserve === cents(r.reserve) &&
        cls === cents(r.cls) &&
        balance === income - expenses - reserve - cls &&
        cents(f.debt) === INITIAL_DEBT * 100 - debt &&
        cents(f.reserve) === INITIAL_RESERVE * 100 + reserve &&
        cents(f.cls) === INITIAL_CLS * 100 + cls &&
        f.debt >= 0 &&
        f.reserve >= 0 &&
        f.cls >= 0;

      reply = [
        "🔍 ФИНАНСОВЫЙ АУДИТ",
        "",
        `Проверено операций: ${rows.length}`,
        `Доходы: ${money(income / 100)}`,
        `Расходы: ${money(expenses / 100)}`,
        `Баланс: ${money(balance / 100)}`,
        "",
        valid
          ? "✅ Расчёты совпадают"
          : "⚠️ Обнаружено расхождение"
      ].join("\n");

    } else if (
      /^\/export(?:\s+\d{1,6})?$/.test(text)
    ) {

      const page = Math.max(
        1, Number(text.split(/\s+/)[1] || 1)
      );

      const rows = await sql`
        SELECT id, amount, category, kind, created_at
        FROM transactions
        WHERE undone_by IS NULL
        ORDER BY id ASC
        LIMIT 10 OFFSET ${(page - 1) * 10}
      `;

      const count = await sql`
        SELECT COUNT(*) AS total
        FROM transactions
        WHERE undone_by IS NULL
      `;

      const pages = Math.max(
        1, Math.ceil(Number(count[0].total) / 10)
      );

      const f = await getFunds();

      reply = [
        "📤 MYMONEY — ЭКСПОРТ",
        `Страница ${page} из ${pages}`,
        "",
        ...rows.map(r =>
          [
            r.id,
            new Date(r.created_at).toLocaleDateString(
              "ru-RU", {timeZone: "Europe/Moscow"}
            ),
            r.amount,
            r.kind,
            r.category
          ].join(" | ")
        ),
        "",
        `Долг: ${money(f.debt)}`,
        `Резерв: ${money(f.reserve)}`,
        `CLS: ${money(f.cls)}`,
        `Цель: ${money(f.goal)}`,
        "",
        page < pages
          ? `Далее: /export ${page + 1}`
          : "Конец выгрузки"
      ].join("\n");

    } else if (text === "/budget") {

      const target = 150000;
      const apartment = 20000;
      const family = 15000;
      const shop = 22500;
      const fixed = apartment + family + shop;
      const r = await getReport("month");

      reply = [
        "📋 БЮДЖЕТ МЕСЯЦА",
        "",
        `План дохода: ${money(target)}`,
        `Фактический доход: ${money(r.income)}`,
        `Выполнение: ${(Number(r.income) / target * 100).toFixed(1)}%`,
        "",
        `Квартира: ${money(apartment)}`,
        `Семья: ${money(family)}`,
        `Барбершоп: ${money(shop)}`,
        `Обязательные расходы: ${money(fixed)}`,
        "",
        `Плановый остаток: ${money(target - fixed)}`,
        `Фактические расходы: ${money(r.expenses)}`,
        `Движение свободных денег: ${money(r.balance)}`,
        "",
        "Плановый остаток без еды и транспорта."
      ].join("\n");

    } else if (text === "/plan") {

      reply = [
        "🧠 РАСПРЕДЕЛЕНИЕ ДЕНЕГ",
        "",
        "Укажи свободную сумму после обязательных расходов.",
        "",
        "Пример: /plan 10000"
      ].join("\n");

    } else if (/^\/plan\s+\d{1,10}$/.test(text)) {

      const available = Number(text.split(/\s+/)[1]);
      const f = await getFunds();

      const debt = Math.min(
        f.debt, Math.floor(available * 0.5)
      );

      const reserve = Math.floor(available * 0.3);
      const cls = available - debt - reserve;

      reply = [
        "🧠 ПЛАН РАСПРЕДЕЛЕНИЯ",
        "",
        `Свободная сумма: ${money(available)}`,
        `💳 На долг: ${money(debt)}`,
        `🛡 В резерв: ${money(reserve)}`,
        `🚘 На CLS: ${money(cls)}`,
        "",
        "Это рекомендация, операции не записаны."
      ].join("\n");

    } else if (text === "/forecast") {

      const f = await getFunds();
      const remaining = Math.max(0, f.goal - f.cls);

      reply = [
        "🚘 ПРОГНОЗ НАКОПЛЕНИЙ",
        "",
        `Цель: ${money(f.goal)}`,
        `Накоплено: ${money(f.cls)}`,
        `Осталось: ${money(remaining)}`,
        "",
        ...[30000, 50000, 70000, 100000].map(n =>
          `${money(n)}/мес. — ${Math.ceil(remaining / n)} мес.`
        ),
        "",
        "Без учёта изменения цены автомобиля."
      ].join("\n");

    } else if (text === "/report") {

      const f = await getFunds();
      const today = await getReport("today");
      const week = await getReport("week");
      const month = await getReport("month");
      const total = await getReport("all");

      reply = [
        "📊 MYMONEY AI — ПОЛНЫЙ ОТЧЁТ",
        "",
        reportText(today, "📅 Сегодня"),
        "",
        reportText(week, "📅 Неделя"),
        "",
        reportText(month, "📅 Месяц"),
        "",
        `💰 Общий денежный поток: ${money(total.balance)}`,
        `💳 Долг партнёру: ${money(f.debt)}`,
        `🛡 Финансовая подушка: ${money(f.reserve)}`,
        `🚘 Mercedes CLS: ${money(f.cls)} / ${money(f.goal)}`
      ].join("\n");

    } else {

      const match = text.match(
        /^([+-])(\d{1,10}(?:[.,]\d{1,2})?)\s+(.{1,150})$/u
      );

      if (!match) {

        reply = [
          "Не понял операцию.",
          "",
          "+2000 стрижка",
          "-500 еда",
          "-2000 долг",
          "-3000 резерв",
          "-5000 cls",
          "",
          "/help — все команды"
        ].join("\n");

      } else {

        const amount =
          Number(match[2].replace(",", ".")) *
          (match[1] === "-" ? -1 : 1);

        const category = match[3].trim();
        const lower = category.toLowerCase();

        let kind = "normal";

        if (["долг", "долг партнеру", "долг партнёру"].includes(lower)) {
          kind = "debt";
        }

        if (["резерв", "подушка", "кубышка"].includes(lower)) {
          kind = "reserve";
        }

        if (["cls", "мерседес", "mercedes", "машина"].includes(lower)) {
          kind = "cls";
        }

        const f = await getFunds();

        if (amount === 0 || !category) {
          reply = "Укажи ненулевую сумму и категорию.";

        } else if (kind === "debt" && amount > 0) {
          reply = "Для погашения долга: -2000 долг";

        } else if (kind === "debt" && -amount > f.debt) {
          reply = `Остаток долга всего ${money(f.debt)}.`;

        } else if (kind === "reserve" && amount > f.reserve) {
          reply = `В резерве только ${money(f.reserve)}.`;

        } else if (kind === "cls" && amount > f.cls) {
          reply = `На Mercedes накоплено только ${money(f.cls)}.`;

        } else {

          const saved = await sql`
            INSERT INTO transactions
              (update_id, amount, category, kind)
            VALUES
              (${updateId}, ${amount}, ${category}, ${kind})
            ON CONFLICT (update_id) DO NOTHING
            RETURNING id
          `;

          if (!saved.length) {

            reply = "Эта операция уже записана.";

          } else if (kind === "debt") {

            const updated = await getFunds();

            reply = [
              "✅ Погашение долга записано",
              `Оплачено: ${money(-amount)}`,
              `Осталось: ${money(updated.debt)}`
            ].join("\n");

          } else if (kind === "reserve") {

            const updated = await getFunds();

            reply = [
              amount < 0
                ? "🛡 Резерв пополнен"
                : "🛡 Деньги выведены из резерва",
              `Сумма: ${money(Math.abs(amount))}`,
              `В резерве: ${money(updated.reserve)}`
            ].join("\n");

          } else if (kind === "cls") {

            const updated = await getFunds();

            reply = [
              amount < 0
                ? "🚘 Копилка Mercedes пополнена"
                : "🚘 Деньги выведены из копилки",
              `Сумма: ${money(Math.abs(amount))}`,
              `Накоплено: ${money(updated.cls)}`
            ].join("\n");

          } else {

            reply = [
              amount > 0
                ? "✅ Доход записан"
                : "✅ Расход записан",
              "",
              `Сумма: ${money(Math.abs(amount))}`,
              `Категория: ${category}`
            ].join("\n");
          }
        }
      }
    }

  } catch (error) {
    console.error("Bot operation failed:", error.code || error.name);
    return res.status(500).end();
  }

  return res.status(200).json({
    method: "sendMessage",
    chat_id: message.chat.id,
    text: reply
  });
};
