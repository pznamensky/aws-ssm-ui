import { REGIONS, saveRegion } from './config';
import type { Session, SessionState } from './session';

function searchableText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function bindRegionPicker(control: HTMLElement, session: Session): (state: SessionState) => void {
  const select = control.querySelector<HTMLSelectElement>('#region')!;
  const picker = control.querySelector<HTMLElement>('#region-picker')!;
  function selectRegion(region: string): void {
    saveRegion(region);
    void session.changeRegion(region);
  }

  for (const [code, name] of REGIONS) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = `${code} · ${name}`;
    select.append(option);
  }
  select.addEventListener('change', () => selectRegion(select.value));

  function updateSelect(state: SessionState): void {
    select.value = state.region;
    select.disabled = state.status === 'connecting';
  }
  if (typeof picker.showPopover !== 'function' || !CSS.supports('position-area', 'block-end span-inline-start')) {
    return updateSelect;
  }

  const trigger = control.querySelector<HTMLButtonElement>('#region-trigger')!;
  const label = trigger.querySelector<HTMLElement>('.region-label')!;
  const input = control.querySelector<HTMLInputElement>('#region-search')!;
  const list = control.querySelector<HTMLUListElement>('#region-results')!;
  const empty = control.querySelector<HTMLElement>('#region-no-matches')!;

  function choose(code: string): void {
    picker.hidePopover();
    trigger.focus();
    selectRegion(code);
  }

  const options = REGIONS.map(([code, name]) => {
    const item = document.createElement('li');
    const nameLabel = document.createElement('span');
    const codeLabel = document.createElement('span');
    item.className = 'region-option';
    item.id = `region-option-${code}`;
    item.dataset.region = code;
    item.setAttribute('role', 'option');
    nameLabel.className = 'region-name';
    nameLabel.textContent = name;
    codeLabel.className = 'region-code';
    codeLabel.textContent = code;
    item.append(nameLabel, codeLabel);
    item.addEventListener('click', () => choose(code));
    list.append(item);
    return { code, item, text: searchableText(`${name} ${code}`) };
  });

  let matches = options;
  let active: HTMLLIElement | undefined;
  function highlight(item?: HTMLLIElement): void {
    active?.removeAttribute('data-active');
    active = item;
    if (item) {
      item.setAttribute('data-active', '');
      input.setAttribute('aria-activedescendant', item.id);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function filter(): void {
    const query = searchableText(input.value).trim();
    const terms = query ? query.split(/\s+/) : [];
    matches = options.filter(({ item, text }) => {
      item.hidden = !terms.every((term) => text.includes(term));
      return !item.hidden;
    });
    empty.hidden = matches.length !== 0;
    list.scrollTop = 0;
    highlight(query ? matches[0]?.item : undefined);
  }

  input.addEventListener('input', filter);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || !matches.length) return;
    if (event.key === 'Enter' && active) {
      event.preventDefault();
      choose(active.dataset.region!);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = matches.findIndex(({ item }) => item === active);
      const next = event.key === 'ArrowDown' ? Math.min(index + 1, matches.length - 1)
        : index === -1 ? matches.length - 1 : Math.max(index - 1, 0);
      const item = matches[next].item;
      highlight(item);
      item.scrollIntoView({ block: 'nearest' });
    }
  });

  control.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !picker.matches(':popover-open')) return;
    event.stopPropagation();
    if (event.isComposing) return;
    event.preventDefault();
    picker.hidePopover();
    trigger.focus();
  });
  control.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && !control.contains(event.relatedTarget) && picker.matches(':popover-open')) {
      picker.hidePopover();
    }
  });
  picker.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'closed') return;
    input.value = '';
    filter();
  });

  select.hidden = true;
  trigger.hidden = false;
  picker.hidden = false;
  return (state) => {
    updateSelect(state);
    trigger.disabled = select.disabled;
    label.textContent = select.selectedOptions[0]?.textContent ?? state.region;
    trigger.setAttribute('aria-label', `AWS region, ${label.textContent}`);
    for (const { code, item } of options) item.setAttribute('aria-selected', String(code === state.region));
    if (trigger.disabled && picker.matches(':popover-open')) picker.hidePopover();
  };
}
