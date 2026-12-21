const preview = document.querySelector('#pasture-preview');
const canvas = preview.querySelector('canvas');
const ctx = canvas.getContext('2d');
const stage = canvas.parentElement;
const controls = preview.querySelector('.preview-controls');
const whistle = controls.querySelector('[data-whistle]');
const pause = controls.querySelector('[data-pause]');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const isHidden = () => document.visibilityState === 'hidden';
const W = 1000, H = 626, TILE = 120;
const BODY = 84 * .8;
const STRIDE = Math.max(8, BODY * .14);
const WALK_FRAMES = [1, 0, 2, 0];
const DOWN_HOLD = .19;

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
  next: 2 + index * 1.1, seed: ((index * 41 + 13) % 113) / 113,
  traveled: 0, goal: null, route: null, home: null, walking: false
}));
const state = { time: 0, paused: motion.matches, gathered: false, shown: false, ready: false };
let atlas, gesture, hover, hoverAge = 0, selected, boxes = [], request = 0, lastFrame = 0;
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
  const inset = BODY * .52;
  x = clamp(x, inset, W - inset);
  y = clamp(y, BODY + 15, H - 31);
  while (creek(x, y)) { x -= 5; y -= 7; }
  return { x, y };
}

function land(ewe, x, y) {
  const target = grass(x, y), gap = BODY * .36;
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

function clearStep(ewe, point, spacing) {
  return !creek(point.x, point.y) && sheep.every(other => {
    if (other === ewe) return true;
    const gap = distance(other, point);
    return gap >= BODY * .36 && (gap >= BODY * spacing || gap >= distance(other, ewe));
  });
}

function chooseTarget(ewe, canWalk) {
  if (canWalk && (state.time < 8 || Math.random() < .5)) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const angle = Math.random() * Math.PI * 2, radius = BODY * (.5 + Math.random() * .82);
      const target = grass(ewe.x + Math.cos(angle) * radius, ewe.y + Math.sin(angle) * radius * .7);
      if (distance(ewe, target) < 12 || !clearStep(ewe, target, .88)) continue;
      ewe.goal = target;
      ewe.pose = 0;
      ewe.traveled = 0;
      ewe.right = target.x > ewe.x;
      return true;
    }
  }
  ewe.pose = [0, 3, 3, 4, 5][Math.floor(Math.random()*5)];
  ewe.next = state.time + (ewe.pose === 5 ? 10 + Math.random()*14 : 3 + Math.random()*7);
  return false;
}

function step(dt) {
  state.time += dt;
  hoverAge += dt;
  if (gesture?.ewe) {
    gesture.held += dt;
    if (gesture.held >= DOWN_HOLD) lift(gesture);
    if (gesture.lifted && !motion.matches) {
      const slice = Math.min(dt, .05);
      gesture.speed += (-100 * gesture.tilt - 11 * gesture.speed) * slice;
      gesture.tilt = clamp(gesture.tilt + gesture.speed * slice, -23, 23);
    }
  }
  const dog = gesture?.dog && gesture.moved && state.time - gesture.drive < .18 ? gesture.point : null;
  let walking = sheep.filter(ewe => ewe.goal).length;
  for (const ewe of sheep) {
    if (gesture?.ewe === ewe) continue;
    ewe.walking = false;
    ewe.trotting = false;
    if (ewe.route) {
      const { from, to, wait, duration } = ewe.route;
      const phase = clamp((state.time - wait) / duration, 0, 1);
      const u = phase * phase * (3 - 2 * phase);
      const next = grass(from.x + (to.x - from.x)*u, from.y + (to.y - from.y)*u);
      const travel = distance(ewe, next);
      Object.assign(ewe, next);
      ewe.traveled += travel;
      ewe.walking = ewe.trotting = phase > 0 && phase < 1 && travel > .01;
      if (phase === 1) {
        ewe.route = null;
        ewe.right = to.right;
        ewe.pose = to.pose;
        ewe.next = state.time + 1.2 + ewe.seed * 4;
      }
      continue;
    }
    const middle = { x: ewe.x, y: ewe.y - BODY*.41 };
    const range = BODY * 1.9;
    if (dog && distance(middle, dog) < range) {
      const gap = distance(middle, dog);
      const stride = BODY * (.36 + 1.1 * (1 - gap / range)) * Math.min(dt, .075);
      const heading = gap < .1 ? (ewe.right ? 0 : Math.PI) : Math.atan2(middle.y - dog.y, middle.x - dog.x);
      ewe.goal = null;
      ewe.pose = 0;
      ewe.next = state.time + 3;
      for (const turn of [0, .54, -.54, 1.02, -1.02, 1.44, -1.44]) {
        const next = grass(ewe.x + Math.cos(heading + turn)*stride, ewe.y + Math.sin(heading + turn)*stride);
        const travel = distance(ewe, next);
        if (travel < .05 || travel > stride + .02 || !clearStep(ewe, next, .72) ||
            distance({ x:next.x, y:next.y-BODY*.41 }, dog) <= gap) continue;
        if (Math.abs(next.x - ewe.x) > .3) ewe.right = next.x > ewe.x;
        Object.assign(ewe, next);
        ewe.traveled += travel;
        ewe.walking = ewe.trotting = true;
        break;
      }
      continue;
    }
    if (state.gathered || state.paused) continue;
    if (ewe === hover || ewe === selected) {
      if (ewe.goal) ewe.next = state.time + 2;
      ewe.goal = null;
      continue;
    }
    if (ewe.goal) {
      const gap = distance(ewe, ewe.goal);
      const travel = Math.min(gap, dt * (16 + ewe.seed*10) * BODY/86);
      const next = gap > .6 ? {
        x: ewe.x + (ewe.goal.x - ewe.x)*travel/gap, y: ewe.y + (ewe.goal.y - ewe.y)*travel/gap
      } : ewe.goal;
      if (gap < .6 || !clearStep(ewe, next, .83)) {
        ewe.goal = null;
        ewe.next = state.time + 2 + Math.random()*5;
      } else {
        Object.assign(ewe, next);
        ewe.traveled += travel;
        ewe.walking = true;
      }
    } else if (state.time >= ewe.next && chooseTarget(ewe, walking < 2)) walking++;
  }
}

function sprite(row, pose, box, right) {
  ctx.save();
  ctx.translate(box.x + (right ? 0 : box.w), box.y);
  if (!right) ctx.scale(-1, 1);
  ctx.drawImage(atlas, pose*TILE, row*TILE, TILE, TILE, 0, 0, box.w, box.h);
  ctx.restore();
}

function gripBox(grip, right) {
  const size = BODY * 1.25;
  // The tuft lies at the top of the lifted atlas frame, slightly right of center.
  const tuftX = right ? 62 : TILE - 62;
  return { x: grip.x - size*tuftX/TILE, y: grip.y - size*8/TILE, w: size, h: size };
}

function groundShadow(ewe, pose) {
  const resting = pose === 5;
  return {
    x: ewe.x - BODY*(resting ? .55 : .52),
    y: ewe.y - BODY*(resting ? .18 : .14),
    w: BODY*(resting ? 1.1 : 1.18), h: BODY*(resting ? .19 : .27)
  };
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
  const unit = BODY, font = clamp(unit * .26, 18, 25);
  ctx.font = `650 ${font}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
  const lifted = gesture?.lifted ? gesture.ewe : null;
  const order = sheep.filter(ewe => ewe !== lifted).sort((a, b) =>
    a === selected ? 1 : b === selected ? -1 : a.y - b.y);
  boxes = order.map(ewe => {
    const stride = ewe.traveled / STRIDE;
    const moving = ewe.walking && !motion.matches;
    const pose = moving ? WALK_FRAMES[Math.floor(stride * 2) % 4] : ewe === hover && ewe.pose !== 5 ? 4 : ewe.pose;
    const h = unit * (pose === 5 ? .67 : pose === 3 ? .80 : .94);
    const hop = moving ? Math.abs(Math.sin(stride * Math.PI)) * (ewe.trotting ? 3.4 : 1.9) : 0;
    const tileSize = unit * 1.15;
    const drawn = { x:ewe.x-tileSize/2, y:ewe.y-hop-tileSize*106/TILE, w:tileSize, h:tileSize };
    const shade = groundShadow(ewe, pose);
    ctx.drawImage(shadow, shade.x, shade.y, shade.w, shade.h);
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
    const grip = gesture.point, box = gripBox(grip, lifted.right);
    const angle = motion.matches ? 0 : gesture.tilt + 3.3*Math.sin(gesture.held*5.5);
    ctx.save();
    ctx.translate(grip.x, grip.y);
    ctx.rotate(angle * Math.PI/180);
    ctx.translate(-grip.x, -grip.y);
    sprite(lifted.row, 6, box, lifted.right);
    ctx.restore();
    const width = metrics(lifted, font);
    const w = Math.min(unit*1.82, width + 12);
    const h = font + 8, below = box.y + box.h*107/TILE + 5;
    label(lifted, { x: clamp(gesture.point.x-w/2, 4, W-w-4), y: below+h < H ? below : Math.max(2, box.y-h-3), w, h }, true, width, 0);
  }
  if (gesture?.dog) {
    const width = 40;
    const p = gesture.point, running = state.time - gesture.drive < .25 && !motion.matches;
    ctx.drawImage(shadow, p.x - width*.37, p.y + width*.14, width*.74, width*.18);
    sprite(7, running ? Math.floor(state.time*13)%4 : 0,
      { x: p.x - width*.57, y: p.y - width*.61, w: width*1.14, h: width*1.14 }, gesture.right);
  }
}

function metrics(ewe, font) {
  if (font === ewe.lastFont) return ewe.width;
  ewe.lastFont = font;
  ewe.width = ctx.measureText(ewe.name).width;
  ewe.prefix = '';
  for (const letter of ewe.name) {
    if (ctx.measureText(ewe.prefix + letter).width > BODY*1.82 - 12) break;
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
  if (gesture || sheep.some(ewe => ewe.route) || !state.paused ||
      (hover && !motion.matches && hover.width > BODY*1.82-12 && hoverAge < hover.width/35+1)) wake();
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

function gather(immediate = false) {
  if (gesture && !immediate) return;
  const spread = state.gathered;
  state.gathered = !spread;
  selected = null;
  hover = null;
  const rank = sheep.slice().sort((a,b) => a.row-b.row || a.name.localeCompare(b.name, 'zh-CN'));
  const spacing = Math.min(138, 830 / rank.length);
  rank.forEach((ewe, i) => {
    if (!spread && !ewe.route) ewe.home = { x:ewe.x, y:ewe.y, right:ewe.right, pose:ewe.pose };
    const to = spread ? ewe.home : { x:W/2 + (i-(rank.length-1)/2)*spacing, y:H*.54, right:true, pose:4 };
    ewe.goal = ewe.route = null;
    ewe.walking = false;
    ewe.pose = 4;
    ewe.traveled = 0;
    ewe.next = state.time + 3;
    if (immediate || motion.matches || state.paused) Object.assign(ewe, to);
    else ewe.route = { from: { x:ewe.x, y:ewe.y }, to,
      wait:state.time + .14 + ewe.seed*.15, duration:Math.min(1.45, .48 + distance(ewe,to)/630) };
  });
  whistle.textContent = spread ? '吹哨集合' : '让羊散开';
  whistle.setAttribute('aria-pressed', String(!spread));
  wake();
}

function lift(press) {
  if (press.lifted) return;
  press.lifted = true;
  press.speed = motion.matches ? 0 : -56;
}

function beginDrag(press, point) {
  if (press.moved || distance(point, press.start) <= (press.lifted ? .5 : 3)) return;
  press.moved = true;
  if (state.gathered) { gather(true); selected = press.ewe; }
  if (press.ewe) lift(press);
}

function cancel(event, dropped) {
  if (gesture?.id !== event.pointerId) return;
  const target = dropped ? pointer(event) : gesture.point;
  const chosen = Number.isFinite(target.x) ? target : gesture.point;
  if (dropped) beginDrag(gesture, chosen);
  const { ewe, offset, moved } = gesture;
  gesture = null;
  delete canvas.dataset.gesture;
  if (dropped && ewe && moved) {
    Object.assign(ewe, land(ewe, chosen.x + offset.x, chosen.y + offset.y));
    ewe.goal = null;
    ewe.pose = 0;
    ewe.next = state.time + 3;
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
    gesture = { id: event.pointerId, point, start: point, ewe, moved: false, lifted: false, held: 0, speed: 0, tilt: 0,
      dog: !ewe, right: true, drive: -10,
      offset: ewe ? { x: ewe.x-point.x, y: ewe.y-point.y } : null };
    if (ewe) ewe.goal = ewe.route = null;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    canvas.dataset.gesture = ewe ? 'sheep' : 'dog';
    wake();
  });
  canvas.addEventListener('pointermove', event => {
    const point = pointer(event);
    if (gesture?.id === event.pointerId) {
      const dx = point.x - gesture.point.x;
      if (Math.abs(point.x - gesture.point.x) > 1) gesture.right = point.x > gesture.point.x;
      beginDrag(gesture, point);
      if (gesture.lifted && !motion.matches) gesture.speed = clamp(gesture.speed + dx*2.9, -190, 190);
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
  whistle.addEventListener('click', () => gather());
  pause.addEventListener('click', () => {
    state.paused = !state.paused;
    if (state.paused) {
      for (const ewe of sheep) if (!ewe.route) { ewe.goal = null; ewe.walking = false; }
    }
    pause.textContent = state.paused ? '继续散步' : '暂停散步';
    pause.setAttribute('aria-pressed', String(state.paused));
    wake();
  });
  sizeCanvas();
}
start();
