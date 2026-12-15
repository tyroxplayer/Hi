const BANK_BIN = "970422"; // MB Bank
const MB_ACCOUNT = "0332785302"; // Số tài khoản của bạn

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function getBalance(env, uid) {
  const r = await env.DB.prepare("SELECT balance FROM users WHERE user_id=?").bind(uid).first();
  return r ? r.balance : 0;
}

async function addBalance(env, uid, amount) {
  await env.DB.prepare(
    "INSERT INTO users(user_id, balance) VALUES(?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = balance + ?"
  ).bind(uid, amount, amount).run();
}

async function handleTelegram(env, update) {
  if (!update.message || !update.message.text) return;
  const chatId = update.message.chat.id;
  const uid = update.message.from.id;
  const username = update.message.from.username || "";
  const text = update.message.text.trim();

  await env.DB.prepare("INSERT OR IGNORE INTO users(user_id, username) VALUES(?,?)").bind(uid, username).run();

  if (text.startsWith("/start")) {
    const bal = await getBalance(env, uid);
    await tg(env, "sendMessage", {
      chat_id: chatId,
      text: `👋 Xin chào ${username || "bạn"}!\n💰 Số dư hiện tại: <b>${bal.toLocaleString()}đ</b>\n\n📌 Lệnh sử dụng:\n/naptien &lt;số tiền&gt; - Tạo mã QR nạp tiền\n/sodu - Kiểm tra số dư`,
      parse_mode: "HTML"
    });
    return;
  }

  if (text.startsWith("/sodu")) {
    const bal = await getBalance(env, uid);
    await tg(env, "sendMessage", { chat_id: chatId, text: `💰 Số dư của bạn: <b>${bal.toLocaleString()}đ</b>`, parse_mode: "HTML" });
    return;
  }

  if (text.startsWith("/naptien")) {
    const parts = text.split(/\s+/);
    const amount = parseInt((parts[1] || "").replace(/[,.]/g, ""), 10);
    
    if (!amount || amount < 10000) {
      await tg(env, "sendMessage", { chat_id: chatId, text: "⚠️ Cú pháp: /naptien 100000 (Số tiền tối thiểu 10.000đ)" });
      return;
    }

    const content = `NAP${uid}`;
    const qrUrl = `https://img.vietqr.io/image/${BANK_BIN}-${MB_ACCOUNT}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(content)}`;
    
    await tg(env, "sendPhoto", {
      chat_id: chatId,
      photo: qrUrl,
      caption: `💰 <b>Nạp tiền</b>\nSố tiền: <b>${amount.toLocaleString()}đ</b>\n🏦 Ngân hàng: MB Bank\n🔢 STK: <code>${MB_ACCOUNT}</code>\n📝 Nội dung: <code>${content}</code>\n\n⚠️ Vui lòng giữ nguyên nội dung chuyển khoản để hệ thống tự động cộng tiền.`,
      parse_mode: "HTML"
    });
    return;
  }
}

async function handleSepay(env, request) {
  const auth = request.headers.get("Authorization") || "";
  const expected = `Apikey ${env.SEPAY_API_KEY}`;
  if (auth !== expected) {
    return new Response(JSON.stringify({ success: false, message: "Unauthorized" }), { status: 401 });
  }

  const data = await request.json();
  if (data.transferType !== "in") {
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  }

  const tid = data.id;
  const amount = parseInt(data.transferAmount || 0, 10);
  const content = (data.content || "").replace(/\s+/g, "").toUpperCase();

  const dup = await env.DB.prepare("SELECT 1 FROM transactions WHERE id=?").bind(tid).first();
  if (dup) return new Response(JSON.stringify({ success: true }), { status: 200 });

  if (content.startsWith("NAP")) {
    const uidStr = content.slice(3);
    if (/^\d+$/.test(uidStr)) {
      const uid = parseInt(uidStr, 10);
      
      await env.DB.prepare("INSERT INTO transactions(id,user_id,amount,status) VALUES(?,?,?,?)")
        .bind(tid, uid, amount, "success").run();
      
      await addBalance(env, uid, amount);
      const bal = await getBalance(env, uid);
      
      await tg(env, "sendMessage", {
        chat_id: uid,
        text: `✅ <b>Nạp tiền thành công!</b>\n💰 Số tiền: +${amount.toLocaleString()}đ\n💳 Số dư mới: <b>${bal.toLocaleString()}đ</b>`,
        parse_mode: "HTML"
      });
      
      if (env.ADMIN_ID) {
        await tg(env, "sendMessage", {
          chat_id: env.ADMIN_ID,
          text: `🔔 <b>Thông báo nạp tiền</b>\n👤 User ID: <code>${uid}</code>\n💰 Số tiền: +${amount.toLocaleString()}đ\n📝 Nội dung: ${content}`,
          parse_mode: "HTML"
        });
      }
    }
  }
  return new Response(JSON.stringify({ success: true }), { status: 200 });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/webhook/telegram" && request.method === "POST") {
      const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (env.TELEGRAM_SECRET && secret !== env.TELEGRAM_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }
      const update = await request.json();
      ctx.waitUntil(handleTelegram(env, update));
      return new Response("OK", { status: 200 });
    }

    if (url.pathname === "/webhook/sepay" && request.method === "POST") {
      return handleSepay(env, request);
    }

    if (url.pathname === "/ping") {
      return new Response("ok", { status: 200 });
    }

    return new Response("Bot is running", { status: 200 });
  }
};
