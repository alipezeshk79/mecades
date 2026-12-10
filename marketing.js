/* MECADES Marketing — encrypted visit records; all customer fields stay in memory until AES-GCM encryption. */
(function () {
  'use strict';
  var API = window.MECADES_AUTH_API_URL || '';
  var state = { key: null, token: '', records: [], selectedId: null, map: null, marker: null, layer: null, recordLayer: null, active: false, controller: null, started: false };
  var LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  var LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  var F = ['name', 'phone', 'company', 'notes', 'latitude', 'longitude', 'address', 'visitAt', 'status'];

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); }
  function fa(v) { return String(v == null ? '' : v).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; }); }
  function asciiDigits(v) { return String(v == null ? '' : v).replace(/[۰-۹٠-٩]/g,function(d){return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)>=0?'۰۱۲۳۴۵۶۷۸۹'.indexOf(d):'٠١٢٣٤٥٦٧٨٩'.indexOf(d));}).replace(/[٫٬]/g,function(c){return c==='٫'?'.':'';}); }
  function clearKey() { state.key = null; state.token = ''; state.records = []; }
  function canWrite() { return !!(window.MECADES && MECADES.auth && MECADES.auth.can('customer.manage')); }
  function destroyMap() {
    if (state.map) { try { state.map.off(); state.map.remove(); } catch (e) {} }
    state.map = null; state.marker = null; state.layer = null; state.recordLayer = null;
  }
  function onLeave() { state.active = false; state.started = false; state.selectedId = null; clearKey(); destroyMap(); var root=document.getElementById('view'), panel=root&&root.querySelector('.mkt-page'); if(panel){panel.querySelectorAll('input,textarea').forEach(function(el){el.value='';});var records=panel.querySelector('#mktRecords');if(records)records.textContent='';} if (state.controller) { try { state.controller.abort(); } catch (e) {} state.controller = null; } }
  function endpoint() { return API; }
  function post(action, payload) {
    if (!endpoint()) return Promise.reject(new Error('نشانی سرویس مرکزی ورود تنظیم نشده است.'));
    if (!window.MECADES || !MECADES.auth || !MECADES.auth.current() || !MECADES.auth.sessionToken())
      return Promise.reject(new Error('برای استفاده از بازاریابی باید ابتدا وارد پنل شوید.'));
    var body = Object.assign({ action: 'axis.marketing.' + action, sessionToken: MECADES.auth.sessionToken(), marketingToken: state.token }, payload || {});
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ctrl) state.controller = ctrl;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 22000);
    return fetch(endpoint(), { method: 'POST', cache: 'no-store', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.text(); }).then(function (t) {
        var j; try { j = JSON.parse(t); } catch (e) { throw new Error('پاسخ سرویس قابل‌خواندن نیست؛ Apps Script و اتصال اینترنت را بررسی کنید.'); }
        if (!j.ok) throw new Error(j.error || 'درخواست انجام نشد.');
        if (j.expiresAt && window.MECADES && MECADES.auth && MECADES.auth.extendSession) MECADES.auth.extendSession(j.expiresAt);
        return j;
      }).catch(function (e) {
        if (e && e.name === 'AbortError') throw new Error('زمان درخواست تمام شد؛ اتصال را بررسی و دوباره تلاش کنید.');
        throw new Error((e && e.message) || 'ارتباط با سرویس مرکزی برقرار نشد.');
      }).finally(function () { clearTimeout(timer); if (state.controller === ctrl) state.controller = null; });
  }
  function fromB64(s) { var x = atob(s); var a = new Uint8Array(x.length); for (var i=0;i<x.length;i++) a[i]=x.charCodeAt(i); return a; }
  function toB64(a) { var s=''; for(var i=0;i<a.length;i++) s += String.fromCharCode(a[i]); return btoa(s); }
  function importKey(b64) { return crypto.subtle.importKey('raw', fromB64(b64), {name:'AES-GCM'}, false, ['encrypt','decrypt']); }
  function encryptObj(obj, id) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({name:'AES-GCM',iv:iv,additionalData:new TextEncoder().encode(id),tagLength:128}, state.key, new TextEncoder().encode(JSON.stringify(obj)))
      .then(function (buf) { return { iv:toB64(iv), ciphertext:toB64(new Uint8Array(buf)) }; });
  }
  function decryptRow(row) {
    return crypto.subtle.decrypt({name:'AES-GCM',iv:fromB64(row.iv),additionalData:new TextEncoder().encode(row.id),tagLength:128},state.key,fromB64(row.ciphertext))
      .then(function (buf) { var d=JSON.parse(new TextDecoder().decode(buf)); d.id=row.id; d.createdAt=row.createdAt; d.updatedAt=row.updatedAt; d.createdBy=row.createdBy; d.createdByName=row.createdByName||row.createdBy||'کاربر نامشخص'; return d; });
  }
  function randomId() { return (crypto.randomUUID ? crypto.randomUUID() : 'mkt-'+Date.now().toString(36)+'-'+Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)),function(x){return x.toString(16).padStart(2,'0');}).join('')); }
  function openSession() {
    if (!crypto || !crypto.subtle) return Promise.reject(new Error('برای رمزنگاری امن، این پنل را در مرورگر به‌روز و از HTTPS باز کنید.'));
    return post('open', {}).then(function (r) { state.token = r.marketingToken; return importKey(r.dataKey).then(function(k){state.key=k;}); });
  }
  function loadRecords() {
    return post('list', {}).then(function(r){
      return Promise.all((r.records||[]).map(function(row){return decryptRow(row).catch(function(){return null;});})).then(function(all){state.records=all.filter(Boolean).sort(function(a,b){return Number(b.visitAt||0)-Number(a.visitAt||0);});});
    });
  }
  function card(d) {
    var expanded=state.selectedId===d.id;
    var detail=expanded?'<div class="mkt-detail"><b>جزئیات مراجعه</b><dl><dt>نام</dt><dd>'+esc(d.name||'—')+'</dd><dt>شماره تماس</dt><dd>'+esc(d.phone||'—')+'</dd><dt>شرکت</dt><dd>'+esc(d.company||'—')+'</dd><dt>نشانی</dt><dd>'+esc(d.address||'—')+'</dd><dt>موقعیت</dt><dd>'+esc(d.latitude==null?'—':fa(d.latitude))+'، '+esc(d.longitude==null?'—':fa(d.longitude))+'</dd><dt>یادداشت</dt><dd>'+esc(d.notes||'—')+'</dd></dl></div>':'';
    return '<article class="mkt-record"><div class="mkt-record-head"><div><strong>'+esc(d.name||'مراجعهٔ بدون نام')+'</strong><small>'+esc(d.company||'مخاطب حضوری')+'</small></div><span class="mkt-status">'+esc(d.status||'پیگیری')+'</span></div><div class="mkt-owner"><i class="mkt-legend-dot" style="--mkt-pin:'+userColor(d)+'"></i><b>بازاریاب: '+esc(d.createdByName||'کاربر نامشخص')+'</b></div><p>'+esc(d.address||'نشانی ثبت نشده')+'</p><div class="mkt-meta"><span>'+esc(d.phone||'بدون شماره')+'</span><span>'+fa(new Date(Number(d.visitAt||Date.now())).toLocaleDateString('fa-IR'))+'</span></div>'+detail+'<div class="mkt-actions"><button type="button" data-mkt-view="'+esc(d.id)+'">'+(expanded?'بستن جزئیات':'جزئیات')+'</button>'+(canWrite()?'<button type="button" class="danger" data-mkt-delete="'+esc(d.id)+'">حذف</button>':'')+'</div></article>';
  }
  function userKey(d){return String(d.createdBy||d.createdByName||'unknown');}
  function userColor(d){var key=userKey(d),hash=2166136261;for(var i=0;i<key.length;i++){hash^=key.charCodeAt(i);hash=Math.imul(hash,16777619);}return 'hsl('+(((hash>>>0)/4294967296*360).toFixed(2))+' 68% 40%)';}
  function needsReturn(d){return /حضور نداشت|مراجعهٔ مجدد|مراجعه مجدد/.test(String(d.status||''));}
  function drawRecordMarkers(){
    if(!state.map||!window.L)return;
    if(state.recordLayer){state.recordLayer.clearLayers();}else state.recordLayer=L.layerGroup().addTo(state.map);
    var bounds=[];
    state.records.forEach(function(d){
      if(d.latitude==null||d.longitude==null||d.latitude===''||d.longitude==='')return;var lat=Number(asciiDigits(d.latitude)),lng=Number(asciiDigits(d.longitude));if(!isFinite(lat)||lat < -90||lat>90||!isFinite(lng)||lng < -180||lng>180)return;
      var color=userColor(d),shape;
      if(needsReturn(d)){
        var square=L.divIcon({className:'mkt-square-icon',html:'<span style="background:'+color+'"></span>',iconSize:[18,18],iconAnchor:[9,9]});
        shape=L.marker([lat,lng],{icon:square,title:'نیازمند مراجعه'});
      }else shape=L.circleMarker([lat,lng],{radius:8,color:'#fff',weight:2,fillColor:color,fillOpacity:.95});
      var who=d.createdByName||'کاربر نامشخص';
      var popup='<div class="mkt-popup"><b>'+esc(d.name||'مراجعهٔ بدون نام')+'</b><br><span>بازاریاب: '+esc(who)+'</span><br><span>وضعیت: '+esc(d.status||'نیازمند پیگیری')+'</span><br><span>'+esc(d.address||'نشانی ثبت نشده')+'</span></div>';
      shape.bindPopup(popup);shape.addTo(state.recordLayer);bounds.push([lat,lng]);
    });
    renderLegend();
    if(bounds.length&&state.map.getZoom()<12)state.map.fitBounds(bounds,{padding:[24,24],maxZoom:13});
  }
  function renderLegend(){
    var el=document.getElementById('mktLegend');if(!el)return;
    var owners={};state.records.forEach(function(d){if(d.latitude==null||d.longitude==null)return;var k=userKey(d);if(!owners[k])owners[k]={name:d.createdByName||'کاربر نامشخص',color:userColor(d)};});
    var people=Object.keys(owners).map(function(k){return '<span class="mkt-legend-item"><i class="mkt-legend-dot" style="--mkt-pin:'+owners[k].color+'"></i>'+esc(owners[k].name)+'</span>';}).join('');
    el.innerHTML=(people||'<span class="mkt-legend-empty">پس از ثبت موقعیت، راهنمای رنگ کاربران نمایش داده می‌شود.</span>')+'<span class="mkt-legend-item"><i class="mkt-legend-square"></i>مربع: عدم حضور / مراجعهٔ مجدد (رنگ = بازاریاب)</span>';
  }
  function view() {
    return '<section class="mkt-page" dir="rtl"><div class="mkt-hero"><div><span class="mkt-eyebrow">MECADES · ارتباطات میدانی</span><h2>بازاریابی و مراجعات حضوری</h2><p>ثبت امن تماس‌های حضوری، موقعیت و پیگیری مشتری</p></div><div class="mkt-stat"><b id="mktCount">۰</b><small>مراجعهٔ ثبت‌شده</small></div></div>'+
      '<div class="mkt-alert" role="status" id="mktMessage">اطلاعات مشتری قبل از ارسال با AES‑GCM رمز می‌شود؛ دادهٔ خام در مرورگر ذخیره نمی‌شود.</div>'+
      '<div class="mkt-columns"><section class="mkt-panel"><div class="mkt-panel-title"><div><span>فرم ثبت</span><h3>مراجعهٔ جدید</h3></div><span class="mkt-lock">رمزنگاری فعال</span></div>'+
      '<form id="mktForm" autocomplete="off"><label>نام مخاطب<input name="name" maxlength="100" required placeholder="نام و نام خانوادگی"></label><div class="mkt-row"><label>شماره تماس<input name="phone" inputmode="tel" maxlength="30" placeholder="اختیاری"></label><label>شرکت / مجموعه<input name="company" maxlength="120" placeholder="اختیاری"></label></div>'+
      '<label>نشانی یا توضیح محل<input name="address" maxlength="300" id="mktAddress" placeholder="با انتخاب نقطه تکمیل می‌شود"></label><div class="mkt-map-tools"><button type="button" class="mkt-secondary" id="mktGps">ثبت موقعیت فعلی من</button><span>موقعیت فقط پس از تأیید مرورگر خوانده می‌شود.</span></div><div class="mkt-map-wrap"><div id="mktMap" aria-label="نقشهٔ انتخاب محل مراجعه"></div><div class="mkt-map-fallback" id="mktMapFallback">نقشه بارگیری نشد یا آفلاین هستید. ثبت مراجعه بدون نقشه ادامه دارد؛ مختصات را می‌توانید وارد کنید.</div></div><div id="mktLegend" class="mkt-legend" aria-label="راهنمای رنگ بازاریاب‌ها"><span class="mkt-legend-empty">پس از ثبت موقعیت، راهنمای رنگ کاربران نمایش داده می‌شود.</span></div>'+
      '<div class="mkt-row"><label>عرض جغرافیایی<input name="latitude" id="mktLat" inputmode="decimal" placeholder="مثلاً ۳۵٫۷"></label><label>طول جغرافیایی<input name="longitude" id="mktLng" inputmode="decimal" placeholder="مثلاً ۵۱٫۴"></label></div><label>یادداشت پیگیری<textarea name="notes" maxlength="1000" rows="3" placeholder="نیاز، محصول موردنظر، اقدام بعدی…"></textarea></label><label>وضعیت<select name="status"><option>نیازمند پیگیری</option><option>تماس برقرار شد</option><option>پیشنهاد ارسال شد</option><option>تبدیل به مشتری</option><option>کسی در محل حضور نداشت</option><option>نیازمند مراجعهٔ مجدد</option><option>بسته شد</option></select></label><div class="mkt-form-actions"><button type="submit" class="mkt-primary" id="mktSubmit">رمزنگاری و ثبت</button><button type="reset" class="mkt-secondary">پاک‌کردن فرم</button></div><small class="mkt-privacy">نام، تماس، شرکت، یادداشت و موقعیت فقط به‌صورت رمز‌شده در شیت جداگانه نگهداری می‌شود.</small></form></section>'+
      '<section class="mkt-panel"><div class="mkt-panel-title"><div><span>دفتر مراجعات</span><h3>مخاطبان ثبت‌شده</h3></div><button type="button" class="mkt-secondary" id="mktRefresh">بازخوانی</button></div><label class="mkt-search">جست‌وجو در این نشست<input id="mktSearch" type="search" placeholder="نام، شرکت یا شماره…" autocomplete="off"></label><div id="mktRecords" class="mkt-records"><div class="mkt-loading">در حال بارگیری امن…</div></div></section></div><div class="mkt-foot">اطلاعات رمز‌شده فقط توسط نشست مجاز همین پنل قابل خواندن است. از این صفحه خارج شوید تا کلید موقت پاک شود.</div></section>';
  }
  function notify(text, bad) { var el=document.getElementById('mktMessage'); if(el){el.textContent=text;el.classList.toggle('bad',!!bad);el.classList.toggle('good',!bad);} }
  function renderList() {
    var box=document.getElementById('mktRecords'); if(!box)return;
    var q=((document.getElementById('mktSearch')||{}).value||'').trim().toLocaleLowerCase();
    var list=state.records.filter(function(d){return !q||[d.name,d.phone,d.company,d.address,d.notes].join(' ').toLocaleLowerCase().indexOf(q)>-1;});
    var count=document.getElementById('mktCount');if(count)count.textContent=fa(state.records.length);
    box.innerHTML=list.length?list.map(card).join(''):'<div class="mkt-empty">هنوز مراجعه‌ای ثبت نشده است.</div>';
    drawRecordMarkers();
  }
  function setPoint(lat,lng) {
    document.getElementById('mktLat').value=fa(lat);document.getElementById('mktLng').value=fa(lng);
    if(state.map){ if(state.marker)state.marker.setLatLng([lat,lng]);else state.marker=window.L.marker([lat,lng]).addTo(state.map); state.map.setView([lat,lng],15); }
    post('reverse',{latitude:Number(lat),longitude:Number(lng)}).then(function(r){if(r.address)document.getElementById('mktAddress').value=r.address;}).catch(function(){notify('مختصات ثبت شد؛ نشانی خودکار در دسترس نیست، می‌توانید دستی وارد کنید.',false);});
  }
  function loadMap() {
    var fallback=document.getElementById('mktMapFallback');
    if(window.L){initMap();return;}
    var link=document.querySelector('link[data-mkt-leaflet]');if(!link){link=document.createElement('link');link.rel='stylesheet';link.href=LEAFLET_CSS;link.dataset.mktLeaflet='1';document.head.appendChild(link);}
    var script=document.querySelector('script[data-mkt-leaflet]');
    function failed(){if(fallback)fallback.style.display='grid';} link.onerror=failed;
    if(script){script.addEventListener('load',initMap,{once:true});script.addEventListener('error',failed,{once:true});return;}
    script=document.createElement('script');script.src=LEAFLET_JS;script.async=true;script.dataset.mktLeaflet='1';script.onload=initMap;script.onerror=failed;document.head.appendChild(script);
    setTimeout(function(){if(!window.L)failed();},10000);
    function initMap(){ if(!state.active||!document.getElementById('mktMap')||!window.L)return;try{if(fallback)fallback.style.display='none';state.map=L.map('mktMap',{scrollWheelZoom:false}).setView([35.7153,51.4043],11);state.layer=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(state.map);state.layer.on('tileerror',function(){if(fallback){fallback.textContent='نقشهٔ پایه در دسترس نیست؛ ثبت مراجعه و ورود دستی مختصات همچنان فعال است.';fallback.style.display='grid';}});if(canWrite())state.map.on('click',function(e){setPoint(e.latlng.lat.toFixed(6),e.latlng.lng.toFixed(6));});setTimeout(function(){if(state.map){state.map.invalidateSize();drawRecordMarkers();}},100);}catch(e){failed();}}
  }
  function bind() {
    var form=document.getElementById('mktForm');
    document.getElementById('mktSearch').addEventListener('input',renderList);
    document.getElementById('mktRefresh').addEventListener('click',function(){loadRecords().then(renderList).catch(function(e){notify(e.message,true);});});
    document.getElementById('mktGps').addEventListener('click',function(){if(!navigator.geolocation){notify('این مرورگر موقعیت‌یابی را پشتیبانی نمی‌کند.',true);return;}if(!confirm('برای تعیین محل مراجعه، موقعیت فعلی دستگاه شما خوانده می‌شود. اجازه می‌دهید؟'))return;notify('در انتظار اجازهٔ مرورگر برای موقعیت مکانی…');navigator.geolocation.getCurrentPosition(function(p){setPoint(p.coords.latitude.toFixed(6),p.coords.longitude.toFixed(6));},function(){notify('دریافت موقعیت ناموفق بود؛ مجوز و تنظیمات مکان را بررسی کنید.',true);},{enableHighAccuracy:true,timeout:12000,maximumAge:60000});});
    form.addEventListener('reset',function(){setTimeout(function(){if(state.marker&&state.map){state.map.removeLayer(state.marker);state.marker=null;}},0);});
    form.addEventListener('submit',function(e){e.preventDefault();var fd=new FormData(form), raw={};F.forEach(function(k){raw[k]=String(fd.get(k)||'').trim();});raw.visitAt=Date.now();
      if(!raw.name){notify('نام مخاطب را وارد کنید.',true);return;}
      raw.latitude=asciiDigits(raw.latitude);raw.longitude=asciiDigits(raw.longitude);var lat=raw.latitude===''?null:Number(raw.latitude),lng=raw.longitude===''?null:Number(raw.longitude);if((lat!==null&&(!isFinite(lat)||lat < -90||lat>90))||(lng!==null&&(!isFinite(lng)||lng < -180||lng>180))){notify('مختصات واردشده معتبر نیست.',true);return;}raw.latitude=lat;raw.longitude=lng;
      var id=randomId(), idem=id, btn=document.getElementById('mktSubmit');btn.disabled=true;btn.textContent='در حال رمزنگاری…';
      encryptObj(raw,id).then(function(enc){return post('save',{record:{id:id,iv:enc.iv,ciphertext:enc.ciphertext,idempotencyKey:idem}});}).then(function(){state.records.unshift(Object.assign({},raw,{id:id,createdAt:Date.now(),updatedAt:Date.now(),createdBy:MECADES.auth.current().id,createdByName:MECADES.auth.current().name}));form.reset();renderList();notify('مراجعه با موفقیت و به‌شکل رمز‌شده ثبت شد.');}).catch(function(err){notify(err.message,true);}).finally(function(){btn.disabled=false;btn.textContent='رمزنگاری و ثبت';});
    });
    document.getElementById('mktRecords').addEventListener('click',function(e){var del=e.target.closest('[data-mkt-delete]'),show=e.target.closest('[data-mkt-view]');if(del){var id=del.getAttribute('data-mkt-delete');if(!confirm('آیا از حذف این مراجعه مطمئن هستید؟ این کار برگشت‌پذیر نیست.'))return;post('delete',{id:id}).then(function(){state.records=state.records.filter(function(x){return x.id!==id;});renderList();notify('مراجعه حذف شد.');}).catch(function(x){notify(x.message,true);});}else if(show){var id=show.getAttribute('data-mkt-view');state.selectedId=state.selectedId===id?null:id;renderList();}});
  }
  function init() {
    if(state.started)return; state.started=true;state.active=true;
    if(!MECADES.auth.current()){notify('برای دسترسی به بازاریابی باید وارد پنل باشید.',true);return;}
    bind();loadMap();
    if(!canWrite()){var form=document.getElementById('mktForm'),panel=form&&form.closest('.mkt-panel');if(panel)panel.classList.add('mkt-readonly');if(form)form.querySelectorAll('input,textarea,select,button').forEach(function(el){el.disabled=true;});notify('حساب شما فقط اجازهٔ مشاهدهٔ مراجعات را دارد؛ ثبت و حذف برای این نقش غیرفعال است.');}
    openSession().then(loadRecords).then(renderList).catch(function(e){notify(e.message,true);var box=document.getElementById('mktRecords');if(box)box.innerHTML='<div class="mkt-empty">اطلاعات بارگیری نشد؛ وضعیت ورود یا اتصال را بررسی کنید.</div>';});
  }
  document.addEventListener('click', function(e){var logout=e.target.closest('[data-act="logout"]');if(logout)onLeave();}, true);
  window.addEventListener('pagehide', onLeave);
  window.MecadesMarketing={view:view,init:init,onLeave:onLeave};
})();
