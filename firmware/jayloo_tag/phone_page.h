#pragma once

const char PHONE_PAGE[] PROGMEM = R"HTML(<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KoichuGuard · Метка</title>
<style>
body{background:#101916;color:#f4f8f4;font:16px/1.5 system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}
h1{font-size:2.4rem;margin-bottom:.25rem;letter-spacing:-.045em}
#status{color:#a3dfba}dl{display:grid;grid-template-columns:1fr auto;gap:.85rem;margin:1.3rem 0;padding:1.2rem;background:#1e2b25;border-radius:1rem}
dd{margin:0;font-variant-numeric:tabular-nums}small{color:#bccac0}
</style>
<main>
<h1>KoichuGuard</h1><small>Телеметрия с метки ESP32-C3</small>
<p id="status" role="status">Ожидаем данные</p>
<dl><dt>Крен</dt><dd id="roll">—</dd><dt>Тангаж</dt><dd id="pitch">—</dd>
<dt>Гироскоп X / Y / Z</dt><dd id="gyro">—</dd><dt>GPS</dt><dd id="gps">—</dd><dt>Пакет</dt><dd id="seq">—</dd></dl>
</main>
<script>
const put=(id,value)=>{document.getElementById(id).textContent=value}
async function refresh(){
  try {
    const reply=await fetch('/api/telemetry',{cache:'no-store',signal:AbortSignal.timeout(2200)})
    if(!reply.ok) throw new Error()
    const p=await reply.json()
    put('status',p.device_id+' · На связи')
    put('seq',p.seq)
    put('roll',p.imu.valid?p.imu.roll_deg.toFixed(1)+'°':'—')
    put('pitch',p.imu.valid?p.imu.pitch_deg.toFixed(1)+'°':'—')
    put('gyro',p.imu.valid?p.imu.gyro_dps.map(v=>v.toFixed(1)).join(' / ')+' °/с':'—')
    put('gps',p.gps.valid?'Фикс получен':'Нет фикса')
  } catch {
    put('status','Ожидаем связь с меткой')
    for(const id of ['seq','roll','pitch','gyro','gps']) put(id,'—')
  }
  setTimeout(refresh,850)
}
refresh()
</script>
</html>)HTML";
