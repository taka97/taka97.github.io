import { calculateBuildingRequirements, createPlanner, formatNumber } from './planner-core.js';
import { resolveLocalizedLabel } from './localized-label.js';
import { createProfileStore, getToolData, updateToolData } from './storage.js';
import { createTable, clearElement, setSummaryValue, setStatus as setStatusElement, renderMissingCard, targetCell, grandTotalFooter, updateStickyBar, renderInstanceBadge, resourceIcon, formatStockInputValue, parseStockInputValue, wireStockInputFormatting } from './table-helpers.js';

const MESSAGES = {
  en: {
    noProfile: 'Create or select an active profile in Settings before planning.',
    storage: 'Browser storage is unavailable. Your calculations will still work.',
    range: 'Choose a target level that is not lower than the current level.',
    inventory: 'Enter a whole number of FC or AFC that is zero or greater.',
    noTargets: 'No target selected yet. Choose a target level for a building to see the Core you need.',
    notSet: 'Not set',
    covered: 'Covered',
    needed: '{amount} needed',
    missing: 'Missing {amount}',
    surplus: 'Surplus {amount}',
    stickyBarLabel: 'Missing:',
    targetSetLabel: 'Target set',
    noTargetLabel: 'No target',
  },
  vi: {
    noProfile: 'Hãy tạo hoặc chọn hồ sơ đang dùng trong Cài đặt trước khi lập kế hoạch.',
    storage: 'Không thể dùng bộ nhớ trình duyệt. Bạn vẫn có thể tính toán.',
    range: 'Chọn cấp mục tiêu không thấp hơn cấp hiện tại.',
    inventory: 'Hãy nhập số FC hoặc AFC nguyên lớn hơn hoặc bằng 0.',
    noTargets: 'Chưa chọn cấp mục tiêu. Hãy chọn cấp mục tiêu cho một công trình để xem Lõi trọng giáp cần thiết.',
    notSet: 'Chưa nhập',
    covered: 'Đã đủ',
    needed: 'Cần {amount}',
    missing: 'Còn thiếu {amount}',
    surplus: 'Dư {amount}',
    stickyBarLabel: 'Còn thiếu:',
    targetSetLabel: 'Đã đặt mục tiêu',
    noTargetLabel: 'Chưa đặt mục tiêu',
  },
};

const root = document.querySelector('[data-forticlad-planner]');

if (root) initializePlanner(root);

async function initializePlanner(container) {
  const language = container.dataset.lang === 'vi' ? 'vi' : 'en';
  const message = MESSAGES[language];
  const elements = getElements(container);
  let planner;
  let store = null;
  let profile = null;
  let storageUnavailable = false;
  let stock = {};

  try {
    planner = createPlanner(JSON.parse(document.querySelector('#forticlad-data').textContent));
  } catch (error) {
    setStatus(elements, error.message, true);
    return;
  }

  try {
    store = await createProfileStore();
    const selectedId = await store.getSelectedProfileId();
    profile = (await store.listProfiles()).find((item) => item.id === selectedId) ?? null;
  } catch (error) {
    storageUnavailable = true;
    setStatus(elements, message.storage, true);
  }

  if (profile) {
    elements.activeProfile.textContent = `${profile.server} — ${profile.name}`;
    const toolData = getToolData(profile, 'forticlad');
    stock = { fc: toolData.stock?.fc, afc: toolData.stock?.afc };
    elements.fcOnHand.value = formatStockInputValue(stock.fc, formatNumber);
    elements.afcOnHand.value = formatStockInputValue(stock.afc, formatNumber);
  } else {
    elements.activeProfile.textContent = language === 'vi' ? 'Chưa chọn hồ sơ.' : 'No active profile selected.';
    elements.fcOnHand.disabled = true;
    elements.afcOnHand.disabled = true;
    if (!storageUnavailable) setStatus(elements, message.noProfile, true);
  }

  const stickyResources = [
    { key: 'fc', label: 'FC', icon: '/assets/images/lands-of-jail/forticlad/forticlad-core.png' },
    { key: 'afc', label: 'AFC' },
    { key: 'hyperalloy', label: 'Hyperalloy', icon: '/assets/images/lands-of-jail/forticlad/hyperalloy.png' },
  ];
  let buildingSlice = { totals: null, stock: null };
  let researchSlice = { totals: null, stock: null };

  function updateCombinedStickyBar() {
    const totals = { ...(buildingSlice.totals || {}), ...(researchSlice.totals || {}) };
    const stock = { ...(buildingSlice.stock || {}), ...(researchSlice.stock || {}) };
    updateStickyBar(elements.stickyBar, stickyResources, totals, stock, message.stickyBarLabel, formatNumber);
  }

  function scrollToSummary() {
    elements.summaryHeading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  document.addEventListener('forticlad:research-totals-changed', (event) => {
    researchSlice = event.detail;
    updateCombinedStickyBar();
  });

  elements.stickyBar.addEventListener('click', scrollToSummary);
  elements.stickyBar.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      scrollToSummary();
    }
  });

  renderBuildingRanges(
    elements.buildingRanges,
    planner,
    buildingRanges(planner, getToolData(profile, 'forticlad')),
    language,
    !profile,
  );

  renderResult();

  elements.buildingRanges.addEventListener('change', async (event) => {
    if (event.target.matches('[data-role="current-level"]')) {
      keepTargetAtOrAboveCurrent(event.target.closest('[data-building-key]'), planner);
    }
    if (updateRangeWarnings(elements.buildingRanges, planner, language)) {
      renderResult();
      return;
    }
    if (profile && store) {
      try {
        profile = await saveForticladData({
          buildingBases: selectedBuildingRanges(elements.buildingRanges),
        });
      } catch (error) {
        setStatus(elements, error.message || message.storage, true);
      }
    }
    renderResult();
  });

  [elements.fcOnHand, elements.afcOnHand].forEach((input) => {
    wireStockInputFormatting(input, (key) => stock[key], formatNumber);
    input.addEventListener('change', async () => {
      if (!profile || !store) return;
      const value = parseStockInputValue(input);
      if (value === undefined) {
        setStatus(elements, message.inventory, true);
        return;
      }
      const stockKey = input.dataset.role === 'fc-on-hand' ? 'fc' : 'afc';
      stock = { ...stock, [stockKey]: value };
      try {
        profile = await saveForticladData({ stock: { [stockKey]: value } });
        renderResult();
      } catch (error) {
        setStatus(elements, error.message || message.storage, true);
      }
    });
  });

  async function saveForticladData(changes) {
    const latest = (await store.listProfiles()).find((item) => item.id === profile.id) ?? profile;
    const current = getToolData(latest, 'forticlad');
    const saved = await store.saveProfile(updateToolData(latest, 'forticlad', {
      ...current,
      ...changes,
      ...(changes.stock ? { stock: { ...current.stock, ...changes.stock } } : {}),
    }));
    if ('buildingBases' in changes) document.dispatchEvent(new CustomEvent('forticlad:building-data-changed'));
    return saved;
  }

  function renderResult() {
    if (!profile) return;
    if (updateRangeWarnings(elements.buildingRanges, planner, language)) {
      clearSummary(elements);
      clearElement(elements.buildingTotals);
      buildingSlice = { totals: null, stock: null };
      updateCombinedStickyBar();
      setStatus(elements, message.range, true);
      return;
    }
    try {
      const result = calculateBuildingRequirements(planner, selectedBuildingRanges(elements.buildingRanges));
      const toolData = getToolData(profile, 'forticlad');
      const inventory = { fc: toolData.stock?.fc, afc: toolData.stock?.afc };
      renderSummary(elements, result, inventory, message);
      buildingSlice = { totals: result.resourceTotals, stock: inventory };
      updateCombinedStickyBar();
      if (result.selectedBuildingKeys.length === 0) {
        renderEmptyResults(elements, message.noTargets);
        setStatus(elements, '');
        return;
      }
      renderTotals(elements.buildingTotals, result, planner, language);
      if (profile) setStatus(elements, '');
    } catch (error) {
      clearSummary(elements);
      clearElement(elements.buildingTotals);
      buildingSlice = { totals: null, stock: null };
      updateCombinedStickyBar();
      if (profile) setStatus(elements, error.message || message.range, true);
    }
  }
}

function getElements(container) {
  const find = (role) => container.querySelector(`[data-role="${role}"]`);
  return {
    activeProfile: find('active-profile'), fcOnHand: find('fc-on-hand'), afcOnHand: find('afc-on-hand'), buildingRanges: find('building-ranges'), status: find('status'),
    buildingTotals: find('building-totals'),
    summaryFcNeeded: find('summary-fc-needed'), summaryFcMissing: find('summary-fc-missing'),
    summaryAfcNeeded: find('summary-afc-needed'), summaryAfcMissing: find('summary-afc-missing'),
    stickyBar: find('sticky-bar'), summaryHeading: container.querySelector('#forticlad-summary-heading'),
  };
}

function buildingRanges(planner, savedData) {
  return Object.fromEntries(planner.buildingKeys.map((key) => {
    const savedRange = savedData?.buildingBases?.[key] ?? {};
    const legacyCurrent = savedData?.currentBase;
    const currentBase = validBase(planner, savedRange.currentBase) ? savedRange.currentBase
      : validBase(planner, legacyCurrent) ? legacyCurrent : planner.steps[0].base;
    const targetBase = validBase(planner, savedRange.targetBase) ? savedRange.targetBase : currentBase;
    const currentIndex = planner.steps.findIndex((step) => step.base === currentBase);
    const targetIndex = planner.steps.findIndex((step) => step.base === targetBase);
    return [key, {
      currentBase,
      targetBase: targetIndex !== -1 && targetIndex < currentIndex ? currentBase : targetBase,
    }];
  }));
}

function validBase(planner, base) {
  return planner.steps.some((step) => step.base === base);
}

function renderBuildingRanges(container, planner, ranges, language, disabled) {
  const currentLabel = language === 'vi' ? 'Cấp hiện tại' : 'Current level';
  const targetLabel = language === 'vi' ? 'Cấp mục tiêu' : 'Target level';
  const message = MESSAGES[language];
  const fragment = document.createDocumentFragment();

  planner.buildingKeys.forEach((key) => {
    const row = document.createElement('div');
    row.className = 'loj-planner__instance-range';
    row.dataset.buildingKey = key;
    const headingRow = document.createElement('div');
    headingRow.className = 'loj-planner__instance-heading';
    const icon = resourceIcon(planner.buildings[key], 'loj-planner__instance-icon');
    if (icon) headingRow.classList.add('has-icon');
    const heading = document.createElement('h3');
    heading.className = 'loj-planner__instance-label';
    heading.textContent = buildingName(key, planner, language);
    heading.id = `forticlad-building-${key}`;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-labelledby', heading.id);
    const badge = document.createElement('span');
    badge.className = 'loj-planner__instance-badge';
    badge.dataset.role = 'instance-badge';
    renderInstanceBadge(badge, ranges[key].currentBase !== ranges[key].targetBase, message.targetSetLabel, message.noTargetLabel);
    const headingText = document.createElement('div');
    headingText.className = 'loj-planner__instance-heading-text';
    headingText.append(heading, badge);
    if (icon) headingRow.append(icon);
    headingRow.append(headingText);
    const error = document.createElement('p');
    error.className = 'loj-planner__range-error';
    error.id = `forticlad-range-error-${key}`;
    error.dataset.role = 'range-error';
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const availableSteps = planner.steps.slice(0, planner.baseIndexes.get(planner.maximumBases[key]) + 1);
    const current = rangeLabel(currentLabel, 'current-level', availableSteps, ranges[key].currentBase, disabled, undefined, language);
    const target = rangeLabel(targetLabel, 'target-level', planner.steps.slice(0, planner.baseIndexes.get(planner.maximumBases[key]) + 1), ranges[key].targetBase, disabled, undefined, language);
    target.querySelector('select').setAttribute('aria-describedby', error.id);
    row.append(headingRow, current, target, error);
    fragment.append(row);
  });

  container.replaceChildren(fragment);
}

function rangeLabel(labelText, role, steps, value, disabled, emptyLabel, language) {
  const label = document.createElement('label');
  label.textContent = labelText;
  const select = document.createElement('select');
  select.dataset.role = role;
  select.disabled = disabled;
  const options = steps.map((step) => new Option(resolveLocalizedLabel(step.label, language, step.base), step.base));
  if (emptyLabel) options.unshift(new Option(emptyLabel, ''));
  select.replaceChildren(...options);
  select.value = value;
  label.append(select);
  return label;
}

function selectedBuildingRanges(container) {
  return Object.fromEntries([...container.querySelectorAll('[data-building-key]')].map((row) => [row.dataset.buildingKey, {
    currentBase: row.querySelector('[data-role="current-level"]').value,
    targetBase: row.querySelector('[data-role="target-level"]').value,
  }]));
}

function keepTargetAtOrAboveCurrent(row, planner) {
  const currentSelect = row.querySelector('[data-role="current-level"]');
  const targetSelect = row.querySelector('[data-role="target-level"]');
  const currentIndex = planner.steps.findIndex((step) => step.base === currentSelect.value);
  const targetIndex = planner.steps.findIndex((step) => step.base === targetSelect.value);

  if (targetIndex !== -1 && targetIndex < currentIndex) targetSelect.value = currentSelect.value;
}

function updateRangeWarnings(container, planner, language) {
  const warning = language === 'vi'
    ? 'Cấp mục tiêu không được thấp hơn cấp hiện tại.'
    : 'Target level cannot be lower than current level.';
  const message = MESSAGES[language];
  let hasInvalidRange = false;

  container.querySelectorAll('[data-building-key]').forEach((row) => {
    const currentSelect = row.querySelector('[data-role="current-level"]');
    const targetSelect = row.querySelector('[data-role="target-level"]');
    const currentIndex = planner.steps.findIndex((step) => step.base === currentSelect.value);
    const targetIndex = planner.steps.findIndex((step) => step.base === targetSelect.value);
    const invalid = targetIndex !== -1 && targetIndex < currentIndex;
    const error = row.querySelector('[data-role="range-error"]');

    row.classList.toggle('is-invalid', invalid);
    targetSelect.setAttribute('aria-invalid', String(invalid));
    error.textContent = invalid ? warning : '';
    error.hidden = !invalid;
    hasInvalidRange ||= invalid;
    renderInstanceBadge(row.querySelector('[data-role="instance-badge"]'), currentSelect.value !== targetSelect.value, message.targetSetLabel, message.noTargetLabel);
  });

  return hasInvalidRange;
}

function renderTotals(container, result, planner, language) {
  const labels = language === 'vi'
    ? ['Mục tiêu', 'Từ', 'Đến', 'Chi phí']
    : ['Target', 'From', 'To', 'Cost'];
  const autoLabel = language === 'vi' ? '(tự động thêm — điều kiện tiên quyết)' : '(auto-added — prerequisite)';
  const rows = result.effectiveBuildingKeys.map((key) => {
    const range = result.effectiveRanges[key];
    const isAuto = result.automaticBuildingKeys.includes(key);
    const target = targetCell(buildingName(key, planner, language), isAuto, autoLabel);
    return [target, stepLabel(planner, range.currentBase, language), stepLabel(planner, range.targetBase, language), formatCost(result.totals[key].fc, result.totals[key].afc)];
  });
  const table = createTable(labels, rows);
  table.className = 'loj-planner__breakdown-table';
  grandTotalFooter(table, language === 'vi' ? 'Tổng cộng' : 'Grand total', formatCost(result.resourceTotals.fc, result.resourceTotals.afc));
  container.replaceChildren(table);
}

function stepLabel(planner, base, language) {
  const step = planner.steps.find((entry) => entry.base === base);
  return resolveLocalizedLabel(step?.label, language, base);
}

function formatCost(fc, afc) {
  const parts = [];
  if (fc > 0) parts.push(`${formatNumber(fc)} FC`);
  if (afc > 0) parts.push(`${formatNumber(afc)} AFC`);
  return parts.length ? parts.join(', ') : '—';
}

function renderSummary(elements, result, inventory, message) {
  renderMissingCard(elements.summaryFcNeeded, elements.summaryFcMissing, result.resourceTotals.fc, inventory.fc, result.selectedBuildingKeys.length > 0, message, formatNumber);
  renderMissingCard(elements.summaryAfcNeeded, elements.summaryAfcMissing, result.resourceTotals.afc, inventory.afc, result.selectedBuildingKeys.length > 0, message, formatNumber);
}

function renderEmptyResults(elements, message) {
  const emptyState = () => {
    const paragraph = document.createElement('p');
    paragraph.textContent = message;
    return paragraph;
  };
  elements.buildingTotals.replaceChildren(emptyState());
}

function clearSummary(elements) {
  [elements.summaryFcNeeded, elements.summaryFcMissing, elements.summaryAfcNeeded, elements.summaryAfcMissing].forEach((output) => setSummaryValue(output, '—'));
}

function buildingName(key, planner, language) {
  return resolveLocalizedLabel(planner.buildings[key]?.label, language, key);
}

function setStatus(elements, value, isError = false) {
  setStatusElement(elements.status, value, isError);
}
