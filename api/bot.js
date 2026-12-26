"use strict";
const { neon } = require("@neondatabase/serverless");
const names = {card:"💳 Карта", home:"🏠 Квартира", food:"🍽 Еда и проезд", reserve:"🛡 Резерв", cls:"🚘 CLS (Банан)", debt:"🤝 Долг партнёру"};
// Keep the stored snapshot order and the original transaction kinds unchanged.
const keys = Object.keys(names);
const aliases = new Map(Object.entries({
  карта:"card", квартира:"home", еда:"food", "еда-проезд":"food",
  резерв:"reserve", подушка:"reserve", банан:"cls", cls:"cls", машина:"cls",
  "на банан":"cls", "на cls":"cls", "на машину":"cls", "на мерседес":"cls",
  "в резерв":"reserve", "в подушку":"reserve", "на подушку":"reserve",
  mercedes:"cls", мерседес:"cls", долг:"debt", "долг партнеру":"debt"
}));
// Also recognize the elongated spelling used as a savings account nickname.
const account = s => aliases.get(s.replace(/бана+н$/, "банан"));
const zero = () => Object.fromEntries(keys.map(k=>[k,0]));
const cents = v => Math.round(Number(String(v).replace(",", "."))*100);
const rub = n => (n/100).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
const signed = n => (n>0?"+":"")+rub(n);
const total = b => keys.slice(0,5).reduce((s,k)=>s+b[k],0);
const amountPattern = /^\d{1,10}([.,]\d{1,2})?$/;
const setup = "Сверка с банком в одном сообщении\n/set карта квартира еда резерв CLS долг\nВместо названий укажи 6 сумм через пробел без пробелов внутри числа. Копейки через запятую.\nПример /set 100 20 30 40 0 50\nДоходы и расходы от сверки не меняются.";
const help = `Финансист · 3.1
+2000 стрижки
-200 кофе — покупка с карты
-1000 еда — с карты на еду
-200 кофе еда — покупка со счёта еды
-1500 квартира — отложить
-500 оплата квартира — потратить с квартиры
-500 резерв — отложить в подушку
+500 резерв — вернуть из резерва на карту
-1000 банан или -1000 cls — отложить на машину
+1000 cls — вернуть с накоплений на карту
-1000 долг — погасить долг партнёру
-100 кубышка — погасить Кубышку с карты
/set — сверить счета
/set карта 100,50 — исправить один остаток
/balance /today /week /month /report
/history /undo /export /audit
/reserve — резерв
/cls и /banana — одна копилка на машину
/debt /goal /forecast /budget /plan`;
function decode(text,b,ready) {
  const parts=text.split(/\s+/);
  if(parts[0]==="/set"){
    const values=parts.slice(1);
    if(values.length===6 && values.every(v=>amountPattern.test(v)))
      return {kind:"snapshot",category:JSON.stringify(values.map(cents)),amount:0};
    const k=account(values[0] || "");
    if(ready && values.length===2 && k && amountPattern.test(values[1]))
      return {kind:"set_"+k,amount:cents(values[1]),category:"Сверка "+names[k]};
    return setup;
  }
  if(!ready) return setup;
  const m=text.match(/^([+-])(\d{1,10}(?:[.,]\d{1,2})?)\s+(.{1,120})$/u);
  if(!m || !cents(m[2])) return "Пример +2000 стрижки или -200 кофе. Подсказки /help";
  const amount=(m[1]==="-"?-1:1)*cents(m[2]),category=m[3];
  const k=account(category);
  let kind=k||"normal";
  if(k==="card") return "Для сверки карты используй /set карта сумма";
  if(!k){
    const tail=account(category.split(" ").at(-1));
    if(["food","home","reserve","cls"].includes(tail)) kind="spend_"+tail;
    if(/^кубышк[ауи]$/.test(category)) kind="credit";
  }
  if(amount>0 && (kind.startsWith("spend_")||["credit","debt"].includes(kind)))
    return "Для оплаты укажи минус. Для возврата перевода укажи плюс и только название счёта.";
  return {amount,category,kind};
}
function apply(b,r,p){
  const {kind:k,amount:n}=r;
  if(k==="snapshot" || k.startsWith("set_")){
    const before=total(b);
    if(k==="snapshot"){
      const vals=JSON.parse(r.category);
      if(vals.length!==6 || !vals.every(Number.isSafeInteger)) throw Error("snapshot");
      keys.forEach((key,i)=>b[key]=vals[i]);
    } else b[k.slice(4)]=n;
    if(p){p.adjust+=total(b)-before;p.sets++;}
    return;
  }
  if(k.startsWith("spend_")){
    b[k.slice(6)]+=n;
    if(p)p.cost-=n;
    return;
  }
  b.card+=n;
  if(k==="normal"){
    if(p){if(n>0)p.income+=n;else p.cost-=n;}
  } else if(k==="credit"||k==="debt"){
    if(k==="debt") b.debt+=n;
    if(p)p.paid-=n;
  } else if(keys.includes(k)&&k!=="card"){
    b[k]-=n;
    if(p)p[k]-=n;
  } else throw Error("kind");
}
function balances(b){
  return ["Остатки по записям",...keys.slice(0,5).map(k=>names[k]+"  "+rub(b[k])),
    "💰 Всего на счетах  "+rub(total(b)),names.debt+"  "+rub(b.debt)].join("\n");
}
function describe(r){
  if(r.kind==="snapshot")return "Сверка всех счетов";
  if(r.kind.startsWith("set_"))return "Сверка "+names[r.kind.slice(4)]+" "+rub(r.amount);
  if(r.kind==="reserve" || r.kind==="cls"){
    const route=r.amount<0?"Карта → "+names[r.kind]:names[r.kind]+" → Карта";
    return route+" · "+rub(Math.abs(r.amount));
  }
  const label={normal:r.amount<0?"Покупка":"Доход",credit:"Погашение",debt:"Погашение",food:"Перевод",home:"Перевод"}[r.kind]||"Покупка";
  return label+" · "+r.category+" "+signed(r.amount);
}
async function run(sql,text,id){
  if(["/start","/help"].includes(text))return help;
  if(text==="/set")return setup;
  // The existing Neon ledger is append-only except for soft undo.
  const rows=await sql`SELECT id,update_id,kind,category,amount,undone_by,
    to_char(created_at AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY HH24:MI') AS stamp,
    (created_at AT TIME ZONE 'Europe/Moscow')::date=(now() AT TIME ZONE 'Europe/Moscow')::date AS today,
    date_trunc('week',created_at AT TIME ZONE 'Europe/Moscow')=date_trunc('week',now() AT TIME ZONE 'Europe/Moscow') AS week,
    date_trunc('month',created_at AT TIME ZONE 'Europe/Moscow')=date_trunc('month',now() AT TIME ZONE 'Europe/Moscow') AS month
    FROM transactions ORDER BY id`;
  if(rows.some(r=>String(r.update_id)===String(id)||String(r.undone_by)===String(id)))return null;
  const active=rows.filter(r=>r.undone_by==null).map(r=>({...r,amount:cents(r.amount)}));
  const b=zero(),periods={};
  let ready=false;
  for(const key of ["today","week","month","all"]){
    const p=periods[key]={...zero(),income:0,cost:0,paid:0,adjust:0,sets:0};
    const scratch=key==="all"?b:zero();
    for(const r of active){
      if(r.kind==="snapshot")ready=true;
      apply(scratch,r,key==="all"||r[key]?p:null);
    }
  }
  const max=rows.at(-1)?.id||0,count=active.length;
  const stale="Счета изменились одновременно. Проверь /history перед повтором.";
  if(text==="/undo"){
    const r=active.at(-1);
    if(!r)return "Нет записей.";
    const [,changed]=await sql.transaction([sql`SELECT pg_advisory_xact_lock(64157283)`,sql`UPDATE transactions SET undone_by=${id}
      WHERE id=${r.id} AND undone_by IS NULL
      AND id=(SELECT max(id) FROM transactions WHERE undone_by IS NULL)
      AND NOT EXISTS(SELECT 1 FROM transactions WHERE undone_by=${id})
      RETURNING id`]);
    return changed.length?"↩️ Отменено · "+describe(r)+"\n/balance":stale;
  }
  if(text==="/history"||/^\/export( \d{1,6})?$/.test(text)){
    const hist=text==="/history",page=Math.max(1,Number(text.split(" ")[1]||1));
    const list=hist?active.slice(-10).reverse():active.slice((page-1)*10,page*10);
    return [hist?"Последние операции":"Журнал · "+page+" из "+Math.max(1,Math.ceil(count/10)),
      ...list.map(r=>r.stamp+" "+(hist?describe(r):[r.id,r.kind,r.amount/100,r.category].join(" | "))),
      !hist&&page*10<count?"/export "+(page+1):"",ready?balances(b):"Остатки ещё не сверены"].filter(Boolean).join("\n");
  }
  if(!ready&&!text.startsWith("/set "))return setup;
  function report(k){
    const p=periods[k],flow=p.income-p.cost-p.paid;
    return [({today:"Сегодня",week:"Текущая неделя",month:"Текущий месяц",all:"За всё время"})[k],
      "Доходы  "+rub(p.income),"Покупки  "+rub(p.cost),"Погашение долгов  "+rub(p.paid),
      "Денежный поток  "+signed(flow),"Переводы с карты за вычетом возвратов",
      ...["home","food","reserve","cls"].map(key=>names[key]+"  "+signed(p[key])),
      p.sets?"Сверок остатков  "+p.sets+" (в доходы не входят)":""].filter(Boolean).join("\n");
  }
  if(text==="/balance")return balances(b);
  if(["/today","/week","/month"].includes(text))return report(text.slice(1))+"\n\n"+balances(b);
  if(text==="/report")return ["today","week","month","all"].map(report).join("\n\n")+"\n\n"+balances(b);
  if(text==="/reserve"||text==="/debt")return names[text.slice(1)]+"  "+rub(b[text.slice(1)]);
  if(text==="/audit"){
    const p=periods.all;
    const valid=total(b)===p.income-p.cost-p.paid+p.adjust&&keys.every(k=>Number.isSafeInteger(b[k])&&b[k]>=0);
    return (valid?"✅ Суммы журнала сходятся":"⚠️ Проверь остатки")+" · записей "+count+"\nБанк не подключён.\n"+balances(b);
  }
  if(text==="/budget")return report("month")+"\n\n"+balances(b);
  if(text.startsWith("/goal")){
    const v=text.split(" ")[1];
    if(!/^\/goal \d{1,10}$/.test(text)||!Number(v))return "/goal 1500000";
    await sql`UPDATE money_settings SET value=${v} WHERE key='cls_goal'`;
    return "Цель "+names.cls+" "+rub(cents(v));
  }
  if(["/cls","/banana","/банан","/forecast"].includes(text)){
    const [g]=await sql`SELECT value FROM money_settings WHERE key='cls_goal'`;
    const goal=cents(g.value),left=Math.max(0,goal-b.cls);
    return [names.cls+" "+rub(b.cls)+" из "+rub(goal),"Осталось "+rub(left),
      ...[30000,50000,70000,100000].map(n=>rub(n*100)+"/мес. — "+Math.ceil(left/(100*n))+" мес.")].join("\n");
  }
  if(text.startsWith("/plan")){
    if(!/^\/plan \d{1,10}$/.test(text))return "/plan 10000";
    const n=cents(text.split(" ")[1]),d=Math.min(b.debt,Math.floor(n/2)),s=Math.floor(n*0.3);
    return "Пример без записи\nДолг "+rub(d)+"\n"+names.reserve+" "+rub(s)+"\n"+names.cls+" "+rub(n-d-s);
  }
  const op=decode(text,b,ready);
  if(typeof op==="string")return op;
  const next={...b};
  apply(next,op);
  const bad=keys.find(k=>next[k]<0);
  if(bad)return "Не записал. "+names[bad]+" сейчас "+rub(b[bad])+". Проверь сумму или /set.";
  if(op.kind==="snapshot"&&ready&&keys.every(k=>b[k]===next[k]))return "Уже совпадает.\n"+balances(b);
  // Serialize writes and reject stale calculations, including simultaneous transfers.
  const [,inserted]=await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(64157283)`,
    sql`INSERT INTO transactions(update_id,amount,category,kind)
      SELECT ${id}::bigint,${(op.amount/100).toFixed(2)}::numeric,${op.category}::text,${op.kind}::text
      WHERE (SELECT coalesce(max(id),0) FROM transactions)=${max}
      AND (SELECT count(*) FROM transactions WHERE undone_by IS NULL)=${count}
      ON CONFLICT(update_id) DO NOTHING RETURNING id`
  ]);
  return inserted.length?"✅ "+describe(op)+"\n"+balances(next):stale;
}
module.exports=async(req,res)=>{
  if(req.method!=="POST")return res.status(200).send("Bot is running");
  const {WEBHOOK_SECRET,OWNER_ID,DATABASE_URL}=process.env;
  if(!WEBHOOK_SECRET||!OWNER_ID||req.headers["x-telegram-bot-api-secret-token"]!==WEBHOOK_SECRET)return res.status(403).end();
  const m=req.body?.message,id=req.body?.update_id;
  if(!Number.isSafeInteger(id)||m?.chat?.type!=="private"||String(m.from?.id)!==OWNER_ID||String(m.chat.id)!==OWNER_ID||typeof m.text!=="string")return res.status(200).end();
  try{
    const reply=await run(neon(DATABASE_URL),m.text.trim().toLowerCase().replace(/ё/g,"е").replace(/\s+/g," "),id);
    if(!reply)return res.status(200).end();
    return res.status(200).json({method:"sendMessage",chat_id:m.chat.id,text:reply});
  }catch(e){
    console.error("Ledger error",e.code||e.name);
    return res.status(500).end();
  }
};
