const preview = document.querySelector('#pasture-preview');
const canvas = preview.querySelector('canvas');
const ctx = canvas.getContext('2d');
const stage = canvas.parentElement;
const controls = preview.querySelector('.preview-controls');
const sizes = controls.querySelector('select');
const whistle = controls.querySelector('[data-whistle]');
const pause = controls.querySelector('[data-pause]');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const isHidden = () => document.visibilityState === 'hidden';
const W = 1000, H = 626, TILE = 120;

// Rows follow the illustrated file types. Columns are idle, two strides,
// grazing, looking up, sleeping, and being carried.
const examples = [
  ['旅行', 0, 188, 239], ['海边.jpg', 1, 531, 167],
  ['五月海边旅行路线图与行前准备清单.pdf', 2, 830, 164],
  ['灵感.txt', 3, 418, 345], ['雨声.wav', 4, 790, 375],
  ['电影.mp4', 5, 200, 479], ['收藏.zip', 6, 618, 511]
];
const sheep = examples.map(([name, row, x, y], index) => ({
  name, row, x, y, right: index % 3 !== 1, pose: [0,3,0,3,0,0,5][index],
  next: 2 + index * .8, goal: null, home: null
}));
const state = { scale: 1, time: 0, paused: motion.matches, gathered: false, shown: false, ready: false };
let atlas, gesture, hover, hoverAge = 0, selected, boxes = [], request = 0, lastFrame = 0;
const body = () => 84 * state.scale;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const contains = (box, p) => p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
const footbox = (x, y, w, h) => ({ x: x - w / 2, y: y - h, w, h });
const shadow = document.createElement('canvas');
shadow.width = 96;
shadow.height = 96;
const sh = shadow.getContext('2d');
const gradient = sh.createRadialGradient(48, 48, 0, 48, 48, 48);
gradient.addColorStop(0, '#463c1b58');
gradient.addColorStop(.55, '#48482338');
gradient.addColorStop(1, '#47532a00');
sh.fillStyle = gradient;
sh.fillRect(0, 0, 96, 96);

function creek(x, y) {
  x *= 1585 / W;
  y *= 992 / H;
  const bank = x < 1410 ? 912 + (1410 - x) * .64 : 912 - (x - 1410) * .53;
  return x >= 1280 && y >= bank && y <= 992 - (x - 1440) * .52;
}

function grass(x, y) {
  const inset = body() * .52;
  x = clamp(x, inset, W - inset);
  y = clamp(y, body() + 15, H - 31);
  while (creek(x, y)) { x -= 5; y -= 7; }
  return { x, y };
}

function land(ewe, x, y) {
  const target = grass(x, y), gap = body() * .36;
  const clear = p => sheep.every(other => other === ewe || distance(other, p) >= gap);
  if (clear(target)) return target;
  for (let ring = 1; ring <= 3; ring++) {
    for (let step = 0; step < 20; step++) {
      const angle = step * Math.PI / 10;
      const p = grass(target.x + Math.cos(angle) * gap * ring, target.y + Math.sin(angle) * gap * ring);
      if (clear(p)) return p;
    }
  }
  return grass(ewe.x, ewe.y);
}

function wake() {
  if (!request && state.shown && state.ready && !isHidden()) request = requestAnimationFrame(frame);
}

function chooseTarget(ewe) {
  ewe.next = state.time + 3 + Math.random() * 5;
  if (Math.random() < .48) {
    ewe.goal = grass(ewe.x + (Math.random() - .5) * 165, ewe.y + (Math.random() - .5) * 99);
  } else ewe.pose = Math.random() < .65 ? 3 : 5;
}

function step(dt) {
  state.time += dt;
  hoverAge += dt;
  for (const ewe of sheep) {
    if (gesture?.ewe === ewe) continue;
    const dog = gesture?.dog && gesture.moved && state.time - gesture.drive < .25 ? gesture.point : null;
    const range = body() * 1.8;
    if (dog && distance(ewe, dog) < range) {
      const gap = Math.max(1, distance(ewe, dog));
      const speed = 100 * (1 - gap / range) * dt;
      const dx = ewe.x - dog.x || 1, dy = ewe.y - dog.y;
      Object.assign(ewe, grass(ewe.x + dx / gap * speed, ewe.y + dy / gap * speed));
      ewe.right = dx > 0;
      ewe.pose = 0;
      ewe.goal = null;
      ewe.next = state.time + 3;
      ewe.driven = true;
      continue;
    }
    ewe.driven = false;
    if (ewe.goal) {
      const gap = distance(ewe, ewe.goal);
      const travel = Math.min(gap, dt * (ewe.ordered ? 215 : 24));
      if (gap < .8) { Object.assign(ewe, ewe.goal); ewe.goal = null; }
      else {
        ewe.right = ewe.goal.x >= ewe.x;
        const x = ewe.x + (ewe.goal.x - ewe.x) * travel / gap;
        const y = ewe.y + (ewe.goal.y - ewe.y) * travel / gap;
        Object.assign(ewe, grass(x, y));
      }
    } else if (!state.gathered && !state.paused && hover !== ewe && state.time > ewe.next) {
      ewe.ordered = false;
      chooseTarget(ewe);
    }
  }
}

function sprite(row, pose, box, right) {
  ctx.save();
  ctx.translate(box.x + (right ? 0 : box.w), box.y);
  if (!right) ctx.scale(-1, 1);
  ctx.drawImage(atlas, pose*TILE, row*TILE, TILE, TILE, 0, 0, box.w, box.h);
  ctx.restore();
}

function label(ewe, rect, badge, fullWidth, age) {
  ctx.save();
  if (badge || ewe === selected) {
    ctx.fillStyle = ewe === selected ? '#3d501cef' : '#fff6dd59';
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 8);
    ctx.fill();
  }
  const viewport = rect.w - 12, scroll = fullWidth > viewport && age >= .55 && !motion.matches;
  let name = ewe.name;
  if (scroll) {
    ctx.beginPath();
    ctx.rect(rect.x + 6, rect.y, viewport, rect.h);
    ctx.clip();
  } else if (fullWidth > viewport) {
    name = ewe.prefix;
  }
  ctx.textAlign = scroll ? 'left' : 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = ewe === selected ? '#fffce3' : '#17331d';
  if (ewe !== selected) { ctx.shadowColor = '#fffecd'; ctx.shadowBlur = 2; }
  const x = scroll ? rect.x + 6 - Math.min(fullWidth - viewport, Math.max(0, age - .9) * 35) : rect.x + rect.w / 2;
  ctx.fillText(name, x, rect.y + rect.h / 2);
  ctx.restore();
}

function render() {
  ctx.clearRect(0, 0, W, H);
  const unit = body(), font = clamp(unit * .26, 18, 25);
  ctx.font = `650 ${font}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
  const lifted = gesture?.moved ? gesture.ewe : null;
  const order = sheep.filter(ewe => ewe !== lifted).sort((a, b) =>
    a === selected ? 1 : b === selected ? -1 : a.y - b.y);
  boxes = order.map(ewe => {
    const moving = ewe.goal || ewe.driven;
    const stride = Math.floor(state.time * 11) % 2;
    const pose = moving && !motion.matches ? 1 + stride : ewe === hover && ewe.pose !== 5 ? 4 : ewe.pose;
    const h = unit * (pose === 5 ? .66 : pose === 3 ? .80 : .94);
    const drawn = footbox(ewe.x, ewe.y + unit*.11, unit*1.15, unit*1.15);
    ctx.drawImage(shadow, ewe.x - unit*.55, ewe.y - unit*.08, unit*1.14, unit*.23);
    sprite(ewe.row, pose, drawn, ewe.right);
    return { ewe, body: footbox(ewe.x, ewe.y, unit*.97, h) };
  });
  const reserved = [];
  for (const item of boxes) {
    const { ewe, body: shape } = item;
    const fullWidth = metrics(ewe, font);
    const w = Math.min(unit*1.82, fullWidth + 12), h = font + 8;
    const x = clamp(ewe.x - w/2, 4, W-w-4);
    const options = [{ x, y: ewe.y + 7, w, h }, { x, y: shape.y - h - 4, w, h }];
    const free = options.find(rect => rect.y > 2 && rect.y + h < H &&
      !boxes.some(other => overlaps(other.body, rect)) && !reserved.some(other => overlaps(other, rect)));
    item.label = free || { x, y: shape.y + shape.h*.3, w, h };
    reserved.push(item.label);
    label(ewe, item.label, !free, fullWidth, hover === ewe ? hoverAge : 0);
  }
  if (lifted) {
    const box = footbox(gesture.point.x, gesture.point.y + unit*.86, unit*1.22, unit*1.22);
    sprite(lifted.row, 6, box, lifted.right);
    const width = metrics(lifted, font);
    const w = Math.min(unit*1.82, width + 12);
    const h = font + 8, below = box.y + box.h + 5;
    label(lifted, { x: clamp(gesture.point.x-w/2, 4, W-w-4), y: below+h < H ? below : Math.max(2, box.y-h-3), w, h }, true, width, 0);
  }
  if (gesture?.dog) {
    const width = 40 * state.scale / .8;
    const p = gesture.point, running = state.time - gesture.drive < .25 && !motion.matches;
    ctx.drawImage(shadow, p.x - width*.5, p.y + width*.17, width, width*.25);
    sprite(7, running ? Math.floor(state.time*13)%4 : 0,
      { x: p.x - width*.57, y: p.y - width*.61, w: width*1.14, h: width*1.14 }, gesture.right);
  }
}

function metrics(ewe, font) {
  if (font === ewe.lastFont && state.scale === ewe.lastScale) return ewe.width;
  ewe.lastFont = font;
  ewe.lastScale = state.scale;
  ewe.width = ctx.measureText(ewe.name).width;
  ewe.prefix = '';
  for (const letter of ewe.name) {
    if (ctx.measureText(ewe.prefix + letter).width > body()*1.82 - 12) break;
    ewe.prefix += letter;
  }
  return ewe.width;
}

function frame(now) {
  request = 0;
  if (!state.shown || isHidden()) { lastFrame = 0; return; }
  if (lastFrame && now - lastFrame < 29) { wake(); return; }
  const dt = lastFrame ? Math.min(.1, (now-lastFrame)/1000) : .033;
  lastFrame = now;
  step(dt);
  render();
  if (gesture || sheep.some(ewe => ewe.goal) || !state.paused ||
      (hover && !motion.matches && hover.width > body()*1.82-12 && hoverAge < hover.width/35+1)) wake();
  else lastFrame = 0;
}

function pointer(event) {
  const r = canvas.getBoundingClientRect();
  return { x: (event.clientX-r.left)*W/r.width, y: (event.clientY-r.top)*H/r.height };
}

function hit(point) {
  const backToFront = boxes.slice().reverse();
  return (backToFront.find(item => contains(item.label, point)) ||
    backToFront.find(item => contains(item.body, point)))?.ewe;
}

function gather() {
  const spread = state.gathered;
  state.gathered = !spread;
  selected = null;
  const rank = sheep.slice().sort((a,b) => a.row-b.row || a.name.localeCompare(b.name, 'zh-CN'));
  const spacing = Math.min(138, 830 / rank.length);
  rank.forEach((ewe, i) => {
    if (!spread) ewe.home = { x: ewe.x, y: ewe.y };
    const point = spread ? ewe.home : { x: W/2 + (i-(rank.length-1)/2)*spacing, y: H*.54 };
    ewe.ordered = true;
    ewe.pose = 0;
    ewe.next = state.time + 3;
    if (motion.matches || state.paused) { Object.assign(ewe, point); ewe.goal = null; }
    else ewe.goal = point;
  });
  whistle.textContent = spread ? '吹哨集合' : '让羊散开';
  whistle.setAttribute('aria-pressed', String(!spread));
  wake();
}

function cancel(event, dropped) {
  if (gesture?.id !== event.pointerId) return;
  const { ewe, point, start, offset, moved } = gesture;
  gesture = null;
  delete canvas.dataset.gesture;
  if (dropped && ewe && moved) {
    const target = pointer(event);
    const chosen = Number.isFinite(target.x) ? target : point;
    Object.assign(ewe, land(ewe, chosen.x + offset.x, chosen.y + offset.y));
    ewe.goal = null;
    ewe.ordered = false;
    ewe.next = state.time + 3;
    if (state.gathered && distance(start, chosen) > 4) ewe.home = { x:ewe.x, y:ewe.y };
  }
  wake();
}

function sizeCanvas() {
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(stage.clientWidth * scale));
  canvas.height = Math.max(1, Math.round(stage.clientHeight * scale));
  ctx.setTransform(canvas.width/W, 0, 0, canvas.height/H, 0, 0);
  wake();
}

async function start() {
  if (!ctx) return;
  atlas = new Image();
  const scenery = new Image();
  atlas.src = 'assets/demo-sprites.webp';
  scenery.src = 'assets/demo-grass.webp';
  try { await Promise.all([atlas.decode(), scenery.decode()]); }
  catch { return; }
  stage.style.backgroundImage = `url("${scenery.src}")`;
  stage.querySelector('.preview-still').hidden = true;
  canvas.hidden = false;
  controls.hidden = false;
  preview.querySelector('figcaption').textContent = '拖动小羊，或按住草地赶羊。网页试玩使用示例文件。';
  state.ready = true;
  state.shown = true;
  pause.setAttribute('aria-pressed', String(state.paused));
  pause.textContent = state.paused ? '继续散步' : '暂停散步';
  new ResizeObserver(sizeCanvas).observe(stage);
  if ('IntersectionObserver' in window) new IntersectionObserver(([entry]) => {
    state.shown = entry.isIntersecting;
    lastFrame = 0;
    wake();
  }).observe(stage);
  document.addEventListener('visibilitychange', () => { lastFrame = 0; wake(); });
  motion.addEventListener('change', () => {
    state.paused = motion.matches;
    pause.textContent = state.paused ? '继续散步' : '暂停散步';
    pause.setAttribute('aria-pressed', String(state.paused));
    wake();
  });
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || gesture) return;
    const point = pointer(event), ewe = hit(point);
    selected = ewe;
    gesture = { id: event.pointerId, point, start: point, ewe, moved: false, dog: !ewe, right: true, drive: -10,
      offset: ewe ? { x: ewe.x-point.x, y: ewe.y-point.y } : null };
    if (ewe) ewe.goal = null;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    canvas.dataset.gesture = ewe ? 'sheep' : 'dog';
    wake();
  });
  canvas.addEventListener('pointermove', event => {
    const point = pointer(event);
    if (gesture?.id === event.pointerId) {
      if (Math.abs(point.x - gesture.point.x) > 1) gesture.right = point.x > gesture.point.x;
      if (distance(point, gesture.start) > 3) gesture.moved = true;
      if (distance(point, gesture.point) > .5) gesture.drive = state.time;
      gesture.point = point;
    } else if (!gesture && hover !== hit(point)) {
      hover = hit(point);
      hoverAge = 0;
      canvas.title = motion.matches ? hover?.name || '' : '';
    }
    wake();
  });
  canvas.addEventListener('pointerleave', () => { hover = null; hoverAge = 0; canvas.title = ''; wake(); });
  canvas.addEventListener('pointerup', event => cancel(event, true));
  canvas.addEventListener('pointercancel', event => cancel(event, false));
  canvas.addEventListener('lostpointercapture', event => cancel(event, false));
  canvas.addEventListener('keydown', event => {
    if (event.key.toLowerCase() === 'z' && !event.repeat) { event.preventDefault(); gather(); }
  });
  sizes.addEventListener('change', () => {
    state.scale = Number(sizes.value);
    for (const ewe of sheep) Object.assign(ewe, grass(ewe.x, ewe.y));
    render();
    wake();
  });
  whistle.addEventListener('click', gather);
  pause.addEventListener('click', () => {
    state.paused = !state.paused;
    if (state.paused) {
      for (const ewe of sheep) if (!ewe.ordered) ewe.goal = null;
    }
    pause.textContent = state.paused ? '继续散步' : '暂停散步';
    pause.setAttribute('aria-pressed', String(state.paused));
    wake();
  });
  sizeCanvas();
}
start();
