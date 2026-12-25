module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(200).send("Bot is running");
  }

  const message = req.body?.message;

  if (!message?.text || message.chat.type !== "private") {
    return res.status(200).end();
  }

  const text = message.text.trim();

  let reply = "Братан, я на связи! 🔥";

  if (text === "/start") {
    reply = [
      "💰 MyMoney AI",
      "",
      "Братан, я запустился!",
      "Связь с Telegram работает.",
      "",
      "Финансовый учёт пока настраивается."
    ].join("\n");
  }

  return res.status(200).json({
    method: "sendMessage",
    chat_id: message.chat.id,
    text: reply
  });
};
