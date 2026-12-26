const { neon } = require("@neondatabase/serverless");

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
    message.chat.type !== "private" ||
    String(message.from?.id) !== owner
  ) {
    return res.status(200).end();
  }

  const text = message.text.trim();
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

    if (text === "/start" || text === "/help") {
      reply = [
        "💰 MyMoney AI",
        "",
        "Твой личный финансовый помощник.",
        "🔐 Доступ только для владельца.",
        "",
        "Как записывать операции:",
        "+12000 стрижки",
        "+6400 академия",
        "-800 еда",
        "-500 транспорт",
        "",
        "/balance — общий баланс",
        "/today — отчёт за сегодня",
        "/help — помощь"
      ].join("\n");

    } else if (
      text === "/balance" ||
      text === "/today"
    ) {
      const rows = await sql`
        SELECT
          COALESCE(SUM(amount)
            FILTER (WHERE amount > 0), 0) AS income,
          COALESCE(-SUM(amount)
            FILTER (WHERE amount < 0), 0) AS expenses,
          COALESCE(SUM(amount), 0) AS balance
        FROM transactions
        WHERE ${text === "/balance"}
          OR (created_at AT TIME ZONE 'Europe/Moscow')::date
          = (NOW() AT TIME ZONE 'Europe/Moscow')::date
      `;

      const r = rows[0];
      const format = n =>
        Number(n).toLocaleString("ru-RU");

      reply = [
        text === "/today"
          ? "📅 Отчёт за сегодня"
          : "📊 Общий отчёт",
        "",
        `💵 Доходы: ${format(r.income)} ₽`,
        `💸 Расходы: ${format(r.expenses)} ₽`,
        `💰 Баланс: ${format(r.balance)} ₽`
      ].join("\n");

    } else {
      const match = text.match(
        /^([+-])(\d{1,10}(?:[.,]\d{1,2})?)\s+(.{1,150})$/u
      );

      if (match) {
        const amount =
          Number(match[2].replace(",", ".")) *
          (match[1] === "-" ? -1 : 1);

        const category = match[3].trim();

        if (amount === 0 || !category) {
          reply = "Укажи ненулевую сумму и категорию.";
        } else {
          const saved = await sql`
            INSERT INTO transactions
              (update_id, amount, category)
            VALUES
              (${req.body.update_id}, ${amount}, ${category})
            ON CONFLICT (update_id) DO NOTHING
            RETURNING id
          `;

          reply = saved.length
            ? [
                amount > 0
                  ? "✅ Доход записан"
                  : "✅ Расход записан",
                "",
                `Сумма: ${Math.abs(amount).toLocaleString("ru-RU")} ₽`,
                `Категория: ${category}`
              ].join("\n")
            : "Эта операция уже записана.";
        }
      } else {
        reply = [
          "Не понял операцию.",
          "",
          "Пример дохода: +2000 стрижка",
          "Пример расхода: -500 еда",
          "",
          "/help — список команд"
        ].join("\n");
      }
    }
  } catch {
    console.error("Database operation failed");
    return res.status(500).end();
  }

  return res.status(200).json({
    method: "sendMessage",
    chat_id: message.chat.id,
    text: reply
  });
};
