const shopping = document.querySelector('#compras');
const plan = document.querySelector('#plano-saida');
const navigation = [...document.querySelectorAll('.plan-nav a')];
const storageKey = 'casa-checklist-plano-saida-v1';
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = value => currency.format(value);
const incomeFields = {
  averageNetIncome: 'Renda líquida média do casal',
  safetyIncome: 'Renda mínima de segurança',
  rentCeiling: 'Teto de aluguel',
  exitFundGoal: 'Meta do fundo de saída',
  exitFundCurrent: 'Valor já acumulado',
};
const expenseFields = {
  water: 'Água', electricity: 'Energia', internet: 'Internet', gas: 'Gás',
  food: 'Alimentação', transport: 'Combustível / deslocamento',
  joaquim: 'Despesas do Joaquim', pets: 'Despesas dos animais',
  carGisele: 'Financiamento do carro da Gisele', carFelipe: 'Financiamento do carro do Felipe',
  fixedInstallments: 'Demais parcelas fixas', unexpected: 'Margem para imprevistos',
};
const entryFields = { deposit: 'Caução (pagamento único)' };
const costFields = { rent: 'Aluguel', condo: 'Condomínio', tax: 'IPTU mensal', other: 'Outros custos' };
const features = {
  pets: 'Aceita animais', office: 'Espaço para escritório', workshop: 'Espaço para oficina',
  yard: 'Pátio / área segura', internet: 'Internet disponível',
};
const statuses = { visitar: 'Visitar', visitado: 'Visitado', favorito: 'Favorito', descartado: 'Descartado' };
const priorities = { obrigatorio: 'Obrigatório', importante: 'Importante', depois: 'Depois' };
const situations = { todos: 'Todos', pendentes: 'Pendentes', concluidos: 'Concluídos' };
let seed, saved, state;
let priority = '', situation = 'todos', editing = false;
let syncing = false;
let localFailed = false;
let openInspections = new Set();
let selectedCategoryId = 'overview';
let incomingTasks;

const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const sum = values => values.reduce((total, value) => total + Math.round(value * 100), 0) / 100;
const percent = (done, total) => total ? Math.round(done / total * 100) : 0;
const newId = () => crypto.randomUUID();
const formatInput = value => Number(value ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function parseMoney(value) {
  const text = value.replace(/^R\$\s*/, '').trim();
  if (!text) return 0;
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(text)) return NaN;
  const amount = Number(text.replaceAll('.', '').replace(',', '.'));
  return Number.isSafeInteger(Math.round(amount * 100)) ? amount : NaN;
}

function updateNavigation() {
  const showPlan = location.hash === '#plano-saida';
  document.body.classList.toggle('show-exit-plan', showPlan);
  shopping.hidden = showPlan;
  plan.hidden = !showPlan;
  navigation.forEach((link, index) => {
    if (Boolean(index) === showPlan) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (showPlan) initialize();
}
window.addEventListener('hashchange', updateNavigation);

let loading;
function initialize() {
  if (state) return sync();
  if (loading) return;
  plan.textContent = 'Carregando Plano de saída…';
  loading = fetch('dados-etapa-2.json').then(response => {
    if (!response.ok) throw Error('Dados indisponíveis');
    return response.json();
  }).then(data => {
    seed = data;
    try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    state = saved?.state ?? defaults();
    render();
    sync();
    setInterval(() => { if (!plan.hidden) sync(); }, 5000);
    window.addEventListener('online', sync);
  }).catch(() => {
    plan.textContent = 'Não foi possível carregar o Plano de saída. Recarregue a página para tentar novamente.';
  }).finally(() => { loading = null; });
}

function defaults() {
  return { categories: structuredClone(seed.categories), finance: structuredClone(seed.financialDefaults), properties: [] };
}

function storeLocal() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(saved));
    localFailed = false;
  } catch {
    localFailed = true;
  }
}

function status(message) {
  const text = incomingTasks ? 'Há alterações em outro aparelho. Escolha qual versão das tarefas manter.' : message;
  plan.querySelector('[data-sync]').textContent = localFailed ? 'Falha ao salvar neste navegador. ' + text : text;
  plan.querySelector('[data-conflict]').hidden = !incomingTasks;
}

function save(syncTasks = false) {
  saved = { ...saved, state, pending: syncTasks || saved?.pending || false };
  storeLocal();
  render();
  sync();
}

async function sync() {
  if (!state || syncing || !syncUrl) return;
  syncing = true;
  const url = syncUrl.replace(/\/$/, '') + '/plano-saida-v1.json';
  try {
    const response = await fetch(url, { headers: { 'X-Firebase-ETag': 'true' }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error('Leitura indisponível');
    const remote = await response.json();
    const remoteTasks = remote ? JSON.parse(remote.payload) : null;
    if (remote && !validCategories(remoteTasks)) throw Error('Cópia remota inválida');
    incomingTasks = null;
    const etag = response.headers.get('ETag');
    if (saved?.pending) {
      const snapshot = JSON.stringify(state.categories);
      if (remote?.payload === snapshot) {
        saved = { state, revision: remote.revision, pending: false };
        storeLocal();
        status('Sincronização das tarefas ativa.');
        return;
      }
      if (remote && remote.revision !== saved.revision) {
        incomingTasks = { categories: remoteTasks, revision: remote.revision };
        status('');
        return;
      }
      if (!etag) throw Error('ETag indisponível');
      const revision = newId();
      const write = await fetch(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag },
        body: JSON.stringify({ revision, payload: snapshot }),
        signal: AbortSignal.timeout(8000),
      });
      if (!write.ok) throw Error('Gravação indisponível');
      const pending = snapshot !== JSON.stringify(state.categories);
      saved = { state, revision, pending };
      storeLocal();
      status(pending ? 'Alterações aguardando sincronização.' : 'Sincronização das tarefas ativa.');
    } else if (remote && remote.revision !== saved?.revision) {
      if (plan.querySelector('dialog[open]')) return;
      state.categories = remoteTasks;
      saved = { state, revision: remote.revision, pending: false };
      storeLocal();
      render();
      status('Sincronização das tarefas ativa.');
    } else {
      status('Sincronização das tarefas ativa.');
    }
  } catch {
    status('Sincronização indisponível. Usando a cópia local.');
  } finally {
    syncing = false;
  }
}

function validCategories(categories) {
  return Array.isArray(categories) && categories.every(category =>
    category && typeof category.id === 'string' && typeof category.name === 'string' &&
    typeof category.description === 'string' && Array.isArray(category.items) &&
    category.items.every(item => item && typeof item.id === 'string' && typeof item.name === 'string' &&
      Object.hasOwn(priorities, item.priority)));
}

function options(values, selected) {
  return Object.entries(values).map(([value, label]) =>
    '<option value="' + html(value) + '"' + (value === selected ? ' selected' : '') + '>' + html(label) + '</option>').join('');
}

function button(label, action, id = '', category = '') {
  return '<button type="button" class="plan-button" data-plan-action="' + action + '" data-id="' + html(id) +
    '" data-category="' + html(category) + '">' + label + '</button>';
}

function check(label, code, id, owner, done) {
  return '<label class="item plan-check"><input type="checkbox" data-check="' + code + '" data-id="' + html(id) +
    '" data-owner="' + html(owner) + '"' + (done ? ' checked' : '') + '><span>' + label + '</span></label>';
}

function stat(label, value) {
  return '<div class="stat"><span class="num">' + value + '</span><span class="lbl">' + label + '</span></div>';
}

function progress(value, label) {
  return '<progress class="plan-progress" value="' + value + '" max="100" aria-label="' + html(label) + '"></progress>';
}

function render() {
  const active = document.activeElement;
  const focusKey = active && plan.contains(active) && !active.closest('dialog') ? active.outerHTML : '';
  const categories = state.categories;
  const selectedCategory = categories.find(category => category.id === selectedCategoryId);
  if (!selectedCategory && selectedCategoryId !== 'properties') selectedCategoryId = 'overview';
  const tasks = categories.flatMap(category => category.items);
  const done = tasks.filter(task => task.done).length;
  const pending = tasks.filter(task => !task.done && task.priority === 'obrigatorio').length;
  const ready = percent(done, tasks.length);
  const finance = state.finance;
  const fundRemaining = Math.max(0, sum([finance.exitFundGoal, -finance.exitFundCurrent]));
  const fundProgress = Math.min(100, percent(finance.exitFundCurrent, finance.exitFundGoal));
  const total = sum([finance.rentCeiling, ...Object.values(finance.monthlyExpenses)]);
  const balance = sum([finance.safetyIncome, -total]);
  const safe = balance > 0 && Math.round(balance * 100) * 100 >= Math.round(finance.safetyIncome * 100) * 15;
  const level = balance < 0 ? 'Inviável' : safe ? 'Seguro' : 'Atenção';
  const explanation = balance < 0 ? 'As despesas superam a renda mínima.' : safe ?
    'A sobra corresponde a pelo menos 15% da renda mínima.' : balance === 0 ?
    'As despesas consomem toda a renda mínima informada.' : 'A sobra fica abaixo de 15% da renda mínima.';
  openInspections = new Set([...plan.querySelectorAll('[data-inspection][open]')].map(details => details.dataset.inspection));
  plan.innerHTML = [
    '<div class="plan-task-layout">', planMenu(categories), '<div class="plan-category-content">',
    '<div', selectedCategoryId === 'overview' ? '' : ' hidden', '><header class="plan-hero"><div class="top-row"><h1>Plano de saída</h1>', button('Editar finanças', 'finance'), '</div>',
    '<div class="plan-overview"><div class="plan-readiness">',
    '<div class="plan-ring" style="--ready:', ready, '%"><strong>', ready, '%</strong></div>',
    '<div><h2>Prontidão para a mudança</h2><p><strong>', done, '/', tasks.length, '</strong> tarefas concluídas</p>',
    '<p class="plan-required"><strong>', pending, '</strong> obrigatórias pendentes</p></div></div>',
    '<div class="plan-fund"><h2>Fundo de saída</h2><p class="plan-fund-value">', money(finance.exitFundCurrent), '</p>',
    progress(fundProgress, 'Progresso do fundo de saída'),
    '<dl><div><dt>Meta</dt><dd>', money(finance.exitFundGoal), '</dd></div>',
    '<div><dt>Falta para a meta</dt><dd>', money(fundRemaining), '</dd></div></dl></div></div></header>',
    '<section class="room plan-section plan-safety" data-level="', safe ? 'safe' : balance < 0 ? 'risk' : 'warning',
    '"><h2>Segurança mensal</h2><div class="stats">',
    stat('Renda mínima de segurança', money(finance.safetyIncome)), stat('Teto de aluguel', money(finance.rentCeiling)),
    stat('Despesas mensais', money(total)), stat('Saldo projetado', money(balance)),
    stat('Resultado da simulação', level), '</div><p>', explanation, ' Simulação com os valores preenchidos.</p></section>',
    '</div><section class="plan-section" aria-label="Tarefas da mudança"', selectedCategory ? '' : ' hidden', '><div class="top-row"><h2>Tarefas da mudança</h2>',
    button(editing ? 'Concluir edição' : 'Editar tarefas', 'editing'), '</div><div class="plan-filters">',
    '<label>Prioridade<select id="plan-priority">', options({ '': 'Todas', ...priorities }, priority), '</select></label>',
    '<label>Situação<select id="plan-situation">', options(situations, situation), '</select></label>',
    '</div>', selectedCategory ? categoryCard(selectedCategory) : '',
    '</section>',
    '<section class="plan-section" aria-labelledby="plan-properties-title"', selectedCategoryId === 'properties' ? '' : ' hidden', '><div class="top-row"><h2 id="plan-properties-title">Comparador de imóveis</h2>',
    button('Cadastrar imóvel', 'property'), '</div>',
    state.properties.length ? '<div class="plan-properties">' + state.properties.map(propertyCard).join('') + '</div>' :
      '<p class="room">Cadastre os imóveis para comparar custos e acompanhar as vistorias.</p>',
    '<p class="sync-status">Fotos, finanças e imóveis ficam salvos neste navegador.</p></section></div></div><div class="reset-row">', button('Restaurar Plano de saída', 'reset'),
    '<span class="sync-status" data-sync role="status"></span></div>',
    '<div data-conflict hidden>', button('Usar tarefas deste navegador', 'keep-local'),
    button('Usar tarefas sincronizadas', 'use-remote'), '</div><dialog class="plan-dialog" aria-labelledby="plan-dialog-title"></dialog>',
  ].join('');
  status(saved?.pending ? 'Alterações aguardando sincronização.' : 'Cópia local disponível.');
  if (focusKey) {
    [...plan.querySelectorAll('button, select, input, a')].find(element => element.outerHTML === focusKey)?.focus();
  }
}

const categorySymbols = new Map([
  ['orcamento-seguro', '◈'], ['fundo-entrada', '◎'], ['requisitos-casa', '⌂'],
  ['documentacao', '▤'], ['visitas-imoveis', '◇'], ['preparacao-mudanca', '▣'], ['primeiro-mes', '☀'],
]);

function planMenu(categories) {
  const entries = [
    { id: 'overview', name: 'Visão geral' },
    ...categories,
    { id: 'properties', name: 'Meus imóveis' },
  ];
  const links = entries.map(entry => {
    const count = entry.items ? '<span class="room-count">' +
      entry.items.filter(task => task.done).length + '/' + entry.items.length + '</span>' : '';
    return '<button type="button" class="plan-category-link" data-plan-action="category" data-id="' + html(entry.id) +
      '"' + (entry.id === selectedCategoryId ? ' aria-current="true"' : '') + '><span>' + html(entry.name) +
      '</span>' + count + '</button>';
  }).join('');
  const choices = entries.map(entry =>
    '<option value="' + html(entry.id) + '"' + (entry.id === selectedCategoryId ? ' selected' : '') +
    '>' + html(entry.name) + '</option>').join('');
  return '<nav class="plan-category-nav" aria-label="Plano de saída"><strong>Plano de saída</strong>' + links +
    '</nav><label class="plan-category-picker">Ir para<select id="plan-category-picker">' + choices + '</select></label>';
}

const guides = new Map([
  ['orcamento-seguro', [
    'Quanto pode custar a moradia em um mês de renda mais baixa, com as contas pagas e uma sobra para imprevistos?',
    [
      'Escolham uma renda líquida conservadora com base nos meses mais fracos. Contem com as entradas recorrentes.',
      'Somem alimentação, transporte, carros, Joaquim, animais, parcelas, contas da casa e a margem para imprevistos.',
      'Na simulação do plano, a meta é sobrar pelo menos 15% da renda mínima depois das despesas. Para estimar o teto de aluguel, tirem essa sobra desejada e as demais despesas da renda mínima.',
      'Ao comparar anúncios, incluam condomínio e IPTU na conta mensal. Guardem caução, frete e instalações no orçamento de entrada.',
    ],
  ]],
  ['documentacao', [
    'Criem uma pasta para cada pessoa que vai assinar ou compor renda. Confirmem os formatos e prazos com a imobiliária.',
    [
      'Identificação com foto (CIN, RG ou CNH) e CPF, se o número não constar no documento.',
      'Comprovante de residência recente, como conta de água, luz ou internet, conforme o que aceitarem.',
      'Comprovantes de renda recentes. Para CLT, separem os últimos holerites. Para renda variável, perguntem se aceitam extratos, IR com recibo ou pró-labore.',
      'Se pedirem, separem certidão de estado civil e documentos do fiador. Confiram se os arquivos estão legíveis e enviem pelo canal oficial.',
    ],
  ]],
  ['preparacao-mudanca', [
    'Organizem a mudança em três momentos para saber o que precisa estar pronto primeiro.',
    [
      'Assim que tiverem a data: confirmem entrega das chaves, vistoria, horário permitido e acesso do caminhão. Cotem frete e agendem água, luz, gás e internet.',
      'Na semana anterior: meçam móveis e passagens, etiquetem as caixas por cômodo, separem documentos e objetos frágeis e combinem quem cuida do Joaquim e dos animais.',
      'No dia: levem a caixa do primeiro dia, confiram as chaves e registrem os medidores e o estado do imóvel antes de descarregar.',
    ],
  ]],
  ['visitas-imoveis', [
    'Façam um registro por imóvel para comparar o custo mensal, o valor de entrada e o que observaram na visita.',
    [
      'Anotem o endereço ou bairro, o aluguel e a caução informada. Condomínio e IPTU entram na conta mensal. A caução fica separada como custo de entrada.',
      'Fotografem cômodos, iluminação e pontos que precisam de atenção. Registrem as fotos e a vistoria no cadastro do imóvel.',
    ],
  ]],
]);

function categoryGuide(id) {
  const guide = guides.get(id);
  if (!guide) return '';
  const [intro, steps] = guide;
  const action = id === 'orcamento-seguro' ? button('Preencher a simulação', 'finance') :
    id === 'visitas-imoveis' ? button('Ver meus imóveis', 'category', 'properties') : '';
  const source = id === 'documentacao' ?
    '<p><a href="https://www.quintoandar.com.br/ajuda/artigo/quais-documentos-o-inquilino-precisa-para-alugar-um-imovel-2kWELMJPFh5ltNHsY44HwM" target="_blank" rel="noopener noreferrer">Exemplos de documentos aceitos</a></p>' : '';
  return '<aside class="plan-guide"><h4>Como fazer na prática</h4><p>' + intro + '</p><ol>' +
    steps.map(step => '<li>' + step + '</li>').join('') + '</ol>' + source + action + '</aside>';
}

function categoryCard(category) {
  const done = category.items.filter(task => task.done).length;
  const visible = category.items.filter(task => (!priority || task.priority === priority) &&
    (situation === 'todos' || Boolean(task.done) === (situation === 'concluidos')));
  return '<article class="room plan-category"><div class="room-head"><h3 class="room-title">' +
    '<span class="plan-symbol" aria-hidden="true">' + (categorySymbols.get(category.id) ?? '◇') + '</span>' + html(category.name) +
    '</h3><span class="room-count">' + done + '/' + category.items.length + '</span></div><p>' +
    html(category.description) + '</p>' + categoryGuide(category.id) + progress(percent(done, category.items.length), 'Progresso de ' + category.name) +
    (visible.length ? visible.map(task => '<div class="plan-task">' + check(html(task.name) +
      ' <small class="tag plan-priority-' + task.priority + '">' + priorities[task.priority] + '</small>', 'task', task.id, category.id, task.done) +
      (editing ? '<div class="plan-actions">' + button('Editar', 'task', task.id, category.id) +
        button('Excluir', 'delete-task', task.id, category.id) + '</div>' : '') + '</div>').join('') :
      '<p>Nenhuma tarefa para os filtros selecionados.</p>') +
    (category.id === 'preparacao-mudanca' ? '<details><summary>Itens para o primeiro dia</summary><ul>' +
      seed.survivalBox.map(item => '<li>' + html(item) + '</li>').join('') + '</ul></details>' : '') +
    (editing ? '<div class="plan-actions">' + button('+ Adicionar tarefa', 'task', '', category.id) +
      button('Excluir categoria', 'delete-category', '', category.id) + '</div>' : '') + '</article>';
}

function safeLink(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

function propertyCard(property) {
  const link = safeLink(property.link);
  const photos = photoGallery(property.photos ?? []);
  const inspections = seed.categories.find(category => category.id === 'visitas-imoveis').items;
  const total = sum(Object.keys(costFields).map(key => property[key]));
  const checked = inspections.filter(item => property.inspection[item.id]).length;
  return [
    '<article class="room plan-property">', photos, '<h3 class="room-title">', html(property.name), '</h3><p>', html(property.address), '</p>',
    link ? '<a href="' + html(link) + '" target="_blank" rel="noopener noreferrer">Abrir anúncio</a>' : '',
    '<div class="plan-total"><strong>', money(total), '</strong> por mês</div><p class="plan-deposit">Caução <strong>',
    property.deposit == null ? 'A confirmar' : money(property.deposit), '</strong></p>',
    '<dl>', ...Object.entries(costFields).map(([key, label]) => '<div><dt>' + label + '</dt><dd>' + money(property[key]) + '</dd></div>'),
    '<div><dt>Quartos</dt><dd>', property.bedrooms ?? '—', '</dd></div><div><dt>Vagas</dt><dd>', property.spaces ?? '—',
    '</dd></div><div><dt>Nota</dt><dd>', property.score == null ? '—' : property.score.toLocaleString('pt-BR') + '/10', '</dd></div>',
    ...Object.entries(features).map(([key, label]) => '<div><dt>' + label + '</dt><dd>' +
      ({ sim: 'Sim', nao: 'Não', '': 'A confirmar' })[property[key]] + '</dd></div>'), '</dl>',
    '<label>Status<select data-property-status="', html(property.id), '">', options(statuses, property.status), '</select></label>',
    property.positive ? '<p><strong>Pontos positivos</strong><br>' + html(property.positive) + '</p>' : '',
    property.negative ? '<p><strong>Pontos negativos</strong><br>' + html(property.negative) + '</p>' : '',
    '<details data-inspection="', html(property.id), '"', openInspections.has(property.id) ? ' open' : '', '><summary>Vistoria · ', checked, '/', inspections.length, '</summary>',
    ...inspections.map(item => check(html(item.name), 'inspection', item.id, property.id, property.inspection[item.id])),
    '</details><div class="plan-actions">', button('Editar', 'property', property.id),
    button('Excluir', 'delete-property', property.id), '</div></article>',
  ].join('');
}

function field(label, key, value, attributes = '') {
  return '<label>' + label + '<input name="' + key + '" value="' + html(value) + '" ' + attributes + '></label>';
}

function cashFields(fields, values) {
  return Object.entries(fields).map(([key, label]) =>
    field(label + ' (R$)', key, formatInput(values[key]), 'inputmode="decimal" data-money')).join('');
}

function dialog(title, fields, submit, syncTasks = false) {
  const modal = plan.querySelector('dialog');
  modal.innerHTML = '<form><h2 id="plan-dialog-title">' + title + '</h2>' + fields +
    '<p data-form-error role="alert"></p><div class="plan-actions"><button type="submit" class="edit-toggle">Salvar</button>' +
    '<button type="button" class="plan-button" data-cancel>Cancelar</button></div></form>';
  modal.querySelector('[data-cancel]').onclick = () => modal.close();
  const form = modal.querySelector('form');
  form.addEventListener('input', event => event.target.setCustomValidity?.(''));
  form.onsubmit = event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    for (const input of form.querySelectorAll('[data-money]')) {
      const amount = parseMoney(input.value);
      if (!Number.isFinite(amount)) {
        input.setCustomValidity('Informe um valor em reais, como 1.234,56.');
        input.reportValidity();
        return;
      }
      values[input.name] = input.hasAttribute('data-optional') && !input.value.trim() ? null : amount;
    }
    for (const input of form.querySelectorAll('[required]')) {
      if (!input.value.trim()) {
        input.setCustomValidity('Preencha este campo.');
        input.reportValidity();
        return;
      }
    }
    const error = submit(values);
    if (error) {
      form.querySelector('[data-form-error]').textContent = error;
      return;
    }
    modal.close();
    save(syncTasks);
  };
  modal.showModal();
}

function financeEditor() {
  const expenseHtml = cashFields(expenseFields, state.finance.monthlyExpenses);
  dialog('Configurações financeiras',
    '<div class="plan-fields">' + cashFields(incomeFields, state.finance) + '</div>' +
    '<fieldset><legend>Despesas mensais</legend><div class="plan-fields">' + expenseHtml + '</div></fieldset>',
    values => {
      for (const key of Object.keys(incomeFields)) state.finance[key] = values[key];
      for (const key of Object.keys(expenseFields)) state.finance.monthlyExpenses[key] = values[key];
    });
}

function photoGallery(photos, editable = false) {
  const images = photos.map((source, index) => {
    if (!/^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(source)) return '';
    const caption = 'Foto ' + (index + 1);
    return '<figure><img src="' + source + '" alt="' + caption + ' do imóvel" loading="lazy">' +
      (editable ? '<button type="button" class="plan-button" data-remove-photo="' + index + '">Remover ' + caption.toLowerCase() + '</button>' : '') +
      '</figure>';
  }).join('');
  return images ? '<div class="plan-photos">' + images + '</div>' : '';
}

async function compressPhoto(file) {
  if (file.size > 15 * 1024 * 1024) throw Error('Cada arquivo deve ter até 15 MB.');
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 900 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.65, 0.5, 0.35]) {
      const photo = canvas.toDataURL('image/jpeg', quality);
      if (photo.length < 120000) return photo;
    }
    throw Error('A foto ficou grande demais. Tente um arquivo menor.');
  } finally {
    image.close();
  }
}

function propertyEditor(property) {
  const value = property ?? {};
  const photos = [...(value.photos ?? [])];
  const fields = [
    field('Nome ou apelido', 'name', value.name, 'required'),
    field('Local (endereço, bairro ou cidade)', 'address', value.address),
    field('Link do anúncio', 'link', value.link, 'type="url" pattern="https?://.+"'),
    cashFields(costFields, value),
    field(entryFields.deposit + ' (R$)', 'deposit', value.deposit == null ? '' : formatInput(value.deposit), 'inputmode="decimal" data-money data-optional'),
    field('Quartos', 'bedrooms', value.bedrooms, 'type="number" min="0" step="1"'),
    field('Vagas', 'spaces', value.spaces, 'type="number" min="0" step="1"'),
    field('Nota (0 a 10)', 'score', value.score, 'type="number" min="0" max="10" step="0.1"'),
    '<label>Status<select name="status">' + options(statuses, value.status ?? 'visitar') + '</select></label>',
    ...Object.entries(features).map(([key, label]) => '<label>' + label + '<select name="' + key + '">' +
      options({ '': 'A confirmar', sim: 'Sim', nao: 'Não' }, value[key] ?? '') + '</select></label>'),
    ...Object.entries({ positive: 'Pontos positivos', negative: 'Pontos negativos' }).map(([key, label]) =>
      '<label>' + label + '<textarea name="' + key + '">' + html(value[key]) + '</textarea></label>'),
  ];
  dialog(property ? 'Editar imóvel' : 'Cadastrar imóvel', '<div class="plan-fields">' + fields.join('') + '</div>' +
    '<fieldset><legend>Fotos do imóvel</legend><label>Adicionar até 4 fotos (JPG, PNG ou WebP)' +
    '<input type="file" accept="image/jpeg,image/png,image/webp" multiple data-property-photos></label>' +
    '<p data-photo-status role="status"></p><div data-photo-preview></div></fieldset>', values => {
    for (const key of ['bedrooms', 'spaces', 'score']) values[key] = values[key] === '' ? null : Number(values[key]);
    const updated = { ...property, ...values, name: values.name.trim(), photos,
      id: property?.id ?? newId(), inspection: property?.inspection ?? {} };
    const properties = property ? state.properties.map(item => item.id === property.id ? updated : item) :
      [...state.properties, updated];
    const next = { ...state, properties };
    try { localStorage.setItem(storageKey, JSON.stringify({ ...saved, state: next })); }
    catch { return 'Sem espaço para salvar no navegador. Remova algumas fotos e tente novamente.'; }
    state = next;
  });
  const modal = plan.querySelector('dialog');
  const picker = modal.querySelector('[data-property-photos]');
  const preview = modal.querySelector('[data-photo-preview]');
  const feedback = modal.querySelector('[data-photo-status]');
  const updatePhotos = () => { preview.innerHTML = photoGallery(photos, true); };
  updatePhotos();
  preview.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-photo]');
    if (!remove) return;
    photos.splice(Number(remove.dataset.removePhoto), 1);
    updatePhotos();
    picker.focus();
  });
  picker.addEventListener('change', async () => {
    const files = [...picker.files];
    if (!files.length) return;
    picker.value = '';
    if (files.length + photos.length > 4) {
      feedback.textContent = 'Cada imóvel pode ter até 4 fotos.';
      return;
    }
    const submit = modal.querySelector('[type=submit]');
    submit.disabled = true;
    picker.disabled = true;
    feedback.textContent = 'Preparando fotos…';
    try {
      photos.push(...await Promise.all(files.map(compressPhoto)));
      updatePhotos();
      feedback.textContent = 'Fotos prontas. Salve o imóvel para guardar.';
    } catch (error) {
      feedback.textContent = error.name === 'Error' ? error.message : 'Não foi possível abrir uma das fotos.';
    } finally {
      submit.disabled = false;
      picker.disabled = false;
    }
  });
}

function taskEditor(category, id) {
  const task = category.items.find(item => item.id === id);
  dialog(task ? 'Editar tarefa' : 'Adicionar tarefa',
    field('Nome da tarefa', 'name', task?.name, 'required') +
    '<label>Prioridade<select name="priority">' + options(priorities, task?.priority ?? 'importante') + '</select></label>',
    values => {
      const changes = { name: values.name.trim(), priority: values.priority };
      if (task) Object.assign(task, changes);
      else category.items.push({ ...changes, id: newId(), done: false });
    }, true);
}

plan.addEventListener('click', event => {
  const control = event.target.closest('[data-plan-action]');
  if (!control) return;
  const { planAction, id, category } = control.dataset;
  const group = state.categories.find(item => item.id === category);
  switch (planAction) {
    case 'category':
      selectedCategoryId = id;
      render();
      const selected = plan.querySelector('.plan-category-link[aria-current]');
      if (selected?.offsetHeight) selected.focus();
      else plan.querySelector('#plan-category-picker')?.focus();
      break;
    case 'editing': editing = !editing; render(); break;
    case 'finance': financeEditor(); break;
    case 'task': taskEditor(group, id); break;
    case 'property': propertyEditor(state.properties.find(item => item.id === id)); break;
    case 'delete-task':
      if (confirm('Excluir esta tarefa?')) { group.items = group.items.filter(item => item.id !== id); save(true); }
      break;
    case 'delete-category':
      if (confirm('Excluir esta categoria e todas as tarefas dela?')) {
        state.categories = state.categories.filter(item => item.id !== category);
        save(true);
      }
      break;
    case 'delete-property':
      if (confirm('Excluir este imóvel e sua vistoria?')) {
        state.properties = state.properties.filter(item => item.id !== id);
        save();
      }
      break;
    case 'keep-local':
      if (incomingTasks && confirm('Substituir a versão sincronizada pelas tarefas deste navegador?')) {
        saved.revision = incomingTasks.revision;
        incomingTasks = null;
        save(true);
      }
      break;
    case 'use-remote':
      if (incomingTasks && confirm('Substituir as tarefas deste navegador pela versão sincronizada?')) {
        state.categories = incomingTasks.categories;
        saved = { state, revision: incomingTasks.revision, pending: false };
        incomingTasks = null;
        storeLocal();
        render();
      }
      break;
    case 'reset':
      if (confirm('Restaurar as tarefas, as finanças e os imóveis do Plano de saída? As alterações desta área serão apagadas.')) {
        state = defaults();
        selectedCategoryId = 'overview';
        priority = '';
        situation = 'todos';
        editing = false;
        openInspections.clear();
        save(true);
      }
      break;
  }
});

plan.addEventListener('change', event => {
  const input = event.target;
  const { check, id, owner, propertyStatus } = input.dataset;
  if (input.id === 'plan-category-picker') {
    selectedCategoryId = input.value;
    render();
    plan.querySelector('#plan-category-picker').focus();
  } else if (input.id === 'plan-priority' || input.id === 'plan-situation') {
    if (input.id === 'plan-priority') priority = input.value;
    else situation = input.value;
    render();
    plan.querySelector('#' + input.id).focus();
  } else if (check === 'task') {
    state.categories.find(category => category.id === owner).items.find(task => task.id === id).done = input.checked;
    save(true);
    const replacement = [...plan.querySelectorAll('[data-check="task"]')].find(item => item.dataset.id === id);
    (replacement ?? plan.querySelector('#plan-situation')).focus();
  } else if (check === 'inspection') {
    state.properties.find(property => property.id === owner).inspection[id] = input.checked;
    save();
    const details = [...plan.querySelectorAll('[data-inspection]')].find(element => element.dataset.inspection === owner);
    details.open = true;
    [...details.querySelectorAll('input')].find(item => item.dataset.id === id).focus();
  } else if (propertyStatus) {
    state.properties.find(property => property.id === propertyStatus).status = input.value;
    save();
    [...plan.querySelectorAll('[data-property-status]')].find(element => element.dataset.propertyStatus === propertyStatus).focus();
  }
});

updateNavigation();

