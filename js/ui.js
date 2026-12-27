// Component directory and information panel. All data goes in through textContent.
const $ = (id) => document.getElementById(id);

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function createDirectory(categories, parts, actions) {
  const tree = $('directory-tree');
  const search = $('component-search');
  const rows = new Map();
  const groups = [];
  const empty = el('p', 'empty-results', 'No matching components');

  for (const category of categories) {
    const members = parts.filter((p) => p.data.category === category.id);
    if (!members.length) continue;
    const box = el('div', 'category');
    const heading = el('div', 'category-heading');
    const toggle = el('button', 'category-toggle', category.name);
    const eye = el('button', 'eye-button');
    const items = el('div', 'category-items');
    const group = { box, items, toggle, eye, members, name: category.name, open: false };
    groups.push(group);
    toggle.addEventListener('click', () => { group.open = !group.open; filter(); });
    eye.addEventListener('click', () => actions.setHidden(members.map((p) => p.data.id), members.some((p) => p.shown)));
    heading.append(toggle, eye);

    for (const part of members) {
      const { id, name } = part.data;
      const row = el('div', 'component-row');
      const button = el('button', 'component-name', name);
      const rowEye = el('button', 'eye-button');
      button.addEventListener('click', () => actions.choose(id));
      for (const [on, off] of [['pointerenter', 'pointerleave'], ['focus', 'blur']]) {
        button.addEventListener(on, () => actions.hover(id));
        button.addEventListener(off, () => actions.hover(null));
      }
      rowEye.addEventListener('click', () => actions.setHidden([id], part.shown));
      row.append(button, rowEye);
      items.append(row);
      rows.set(part, { row, eye: rowEye, group, name });
    }
    box.append(heading, items);
    tree.append(box);
  }
  tree.append(empty);

  function filter() {
    const query = search.value.trim().toLowerCase();
    let total = 0;
    for (const group of groups) {
      let shown = 0;
      for (const part of group.members) {
        const { row, name } = rows.get(part);
        const match = !query || `${name} ${part.data.id} ${group.name}`.toLowerCase().includes(query);
        row.hidden = !match;
        if (match) shown++;
      }
      total += shown;
      group.box.hidden = !shown;
      group.items.hidden = !(query || group.open);
      group.box.classList.toggle('is-open', !group.items.hidden);
      group.toggle.setAttribute('aria-expanded', String(!group.items.hidden));
    }
    empty.hidden = total > 0;
    $('component-count').textContent = query ? `${total} of ${parts.length} parts` : `${parts.length} parts`;
  }
  search.addEventListener('input', filter);
  filter();

  const eyeState = (button, hidden, name) => {
    button.setAttribute('aria-pressed', String(hidden));
    button.setAttribute('aria-label', `${hidden ? 'Show' : 'Hide'} ${name}`);
  };

  return {
    update(selected, hovered) {
      for (const [part, { row, eye, name }] of rows) {
        row.classList.toggle('is-selected', part === selected);
        row.classList.toggle('is-hovered', part === hovered);
        row.classList.toggle('is-hidden', !part.shown);
        eyeState(eye, !part.shown, name);
      }
      for (const group of groups) eyeState(group.eye, !group.members.some((p) => p.shown), group.name);
    },
    reveal(part) {
      const entry = rows.get(part);
      if (!entry) return;
      if (search.value && entry.row.hidden) search.value = '';
      entry.group.open = true;
      filter();
      entry.row.scrollIntoView({ block: 'nearest' });
    },
  };
}

export function createInfoPanel(categories, byId, actions) {
  const panel = $('info-panel');
  const list = (id, value) => { $(id).textContent = value || 'Not documented.'; };
  const open = (on) => {
    panel.classList.toggle('is-open', on);
    panel.setAttribute('aria-hidden', String(!on));
    panel.inert = !on;
  };
  const service = el('section', 'info-section');
  const serviceText = el('p');
  service.append(el('h3', '', 'Service'), serviceText);
  $('connected-section').before(service);
  const specs = (rows = []) => {
    $('specs-section').hidden = !rows.length;
    $('info-specs').replaceChildren(...rows.map(([key, value]) => {
      const tr = el('tr');
      const th = el('th', '', key);
      th.scope = 'row';
      tr.append(th, el('td', '', value));
      return tr;
    }));
    panel.querySelector('.info-scroll').scrollTop = 0;
  };
  return {
    showEngine(engine) {
      panel.classList.add('is-engine');
      $('info-category').textContent = 'Engine';
      $('info-name').textContent = engine.name || '1GR-FE';
      specs(engine.specs);
      open(true);
    },
    show(part) {
      open(!!part);
      if (!part) return;
      panel.classList.remove('is-engine');
      const d = part.data;
      $('info-category').textContent = categories.find((c) => c.id === d.category)?.name || d.category;
      $('info-name').textContent = d.name;
      const verified = d.confidence === 'verified';
      $('info-confidence').textContent = verified ? 'Verified' : 'Approximate';
      $('info-confidence').classList.toggle('approximate', !verified);
      $('info-accuracy').textContent = d.accuracy || '';
      list('info-purpose', d.purpose);
      list('info-how', d.how);
      list('info-location', d.location);
      service.hidden = !d.service;
      serviceText.textContent = d.service || '';
      const linked = (d.interacts || []).filter((id) => byId.has(id));
      $('connected-section').hidden = !linked.length;
      $('info-connected').replaceChildren(...linked.map((id) => {
        const chip = el('button', 'chip', byId.get(id).data.name);
        chip.addEventListener('click', () => actions.choose(id));
        return chip;
      }));
      specs(d.specs);
    },
    pressed(isolate, hidden, ghost) {
      $('action-isolate').setAttribute('aria-pressed', String(isolate));
      $('action-hide').setAttribute('aria-pressed', String(hidden));
      $('action-hide').textContent = hidden ? 'Show' : 'Hide';
      $('action-seethrough').setAttribute('aria-pressed', String(ghost));
    },
  };
}
