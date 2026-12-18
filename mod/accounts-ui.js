(() => {
  'use strict';
  if (window.top !== window) return;
  if (window.__frAccountsUiInstalled) return;
  window.__frAccountsUiInstalled = true;

  const fc = window.freakClient;
  if (!fc || typeof fc.getAccounts !== 'function') return;

  // Показываем плашки только в меню лаунчера, скрываем в 3D-мире
  function isLauncherMenuVisible() {
    if (document.pointerLockElement) return false;
    const btns = [...document.querySelectorAll('button, a')];
    for (const el of btns) {
      const txt = (el.textContent || '').trim();
      if (/^(войти в мир|войти через twitch|войти|сменить скин)$/i.test(txt)) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return true;
      }
    }
    return false;
  }

  const host = document.createElement('freakrating-accounts-dark');
  // Позиция: ЛЕВЫЙ ВЕРХНИЙ УГОЛ
  host.style.cssText = 'all:initial!important;position:fixed!important;left:22px!important;top:22px!important;z-index:2147483640!important;pointer-events:none!important;display:block!important;';
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * {
        box-sizing: border-box;
        user-select: none;
      }
      .stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 276px;
        pointer-events: auto;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      }
      .stack.hidden {
        display: none !important;
      }

      /* Тёмная карточка в стиле лаунчера */
      .pill {
        position: relative;
        height: 52px;
        border-radius: 8px;
        padding: 0 10px 0 8px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        cursor: pointer;
        flex-shrink: 0;
        background: #141418;
        border: 1px solid #2b2b33;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
        color: #f2f2f5;
        transition: background 0.14s ease, border-color 0.14s ease, transform 0.14s ease;
      }
      .pill:hover {
        background: #1c1c22;
        border-color: #3f3f4a;
      }
      .pill.active {
        background: #191920;
        border-color: #d4d4dc;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);
      }

      /* Кнопка "Аккаунты ▾" */
      .toggle-pill {
        height: 42px;
        padding: 0 14px;
        font-size: 13.5px;
        font-weight: 600;
        color: #e4e4ec;
      }
      .toggle-left {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .count-badge {
        font-size: 11px;
        font-weight: 700;
        padding: 1px 7px;
        border-radius: 4px;
        background: #2a2a33;
        color: #e4e4ec;
      }
      .chevron {
        width: 17px;
        height: 17px;
        opacity: 0.85;
        transition: transform 0.18s ease;
      }
      .chevron.open {
        transform: rotate(180deg);
      }

      /* Выпадающий прокручиваемый список */
      .drawer {
        display: none;
        flex-direction: column;
        gap: 8px;
        padding: 8px;
        border-radius: 8px;
        background: #101014;
        border: 1px solid #26262e;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
      }
      .drawer.open {
        display: flex;
      }
      .scroll-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 240px;
        overflow-y: auto;
        padding-right: 4px;
      }
      .scroll-list::-webkit-scrollbar {
        width: 5px;
      }
      .scroll-list::-webkit-scrollbar-track {
        background: #17171c;
        border-radius: 4px;
      }
      .scroll-list::-webkit-scrollbar-thumb {
        background: #383844;
        border-radius: 4px;
      }
      .scroll-list::-webkit-scrollbar-thumb:hover {
        background: #505060;
      }
      .empty-hint {
        font-size: 12px;
        color: #8a8a98;
        text-align: center;
        padding: 6px 4px;
      }

      /* Кнопка "+ Добавить аккаунт" */
      .add-pill {
        height: 40px;
        justify-content: center;
        gap: 8px;
        font-size: 13.5px;
        font-weight: 600;
        background: #1d1d24;
        border-color: #32323d;
        color: #f2f2f5;
      }
      .add-pill:hover {
        background: #282832;
        border-color: #4a4a5a;
      }
      .plus {
        font-size: 19px;
        font-weight: 400;
        line-height: 1;
      }

      /* Квадратная рамка под голову скина (как на 3 фото) */
      .avatar {
        width: 36px;
        height: 36px;
        border-radius: 4px;
        flex-shrink: 0;
        background: #0a0a0d;
        border: 1px solid #26262e;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .avatar img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        image-rendering: pixelated;
        display: block;
      }
      .avatar.empty {
        visibility: hidden;
        width: 0;
        margin-right: -10px;
        border: none;
      }

      /* Ник с пиксельным шрифтом из лаунчера */
      .nick {
        flex: 1;
        min-width: 0;
        font-size: 15px;
        font-weight: 700;
        letter-spacing: 0.02em;
        color: #ffffff;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--fr-nick-font, "Minecraft", "Press Start 2P", monospace);
      }

      /* Красная кнопка выхода */
      .logout-btn {
        width: 30px;
        height: 30px;
        border-radius: 6px;
        border: none;
        flex-shrink: 0;
        background: #d92626;
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.14s ease, transform 0.14s ease;
      }
      .logout-btn:hover {
        background: #f03232;
        transform: scale(1.04);
      }
      .logout-btn svg {
        width: 15px;
        height: 15px;
      }

      /* Компактные карточки в выпадающем списке */
      .pill.compact {
        height: 44px;
        padding: 0 8px 0 6px;
      }
      .pill.compact .avatar {
        width: 30px;
        height: 30px;
      }
      .pill.compact .nick {
        font-size: 13.5px;
      }
      .pill.compact .logout-btn {
        width: 26px;
        height: 26px;
      }
    </style>
    <div class="stack">
      <div class="main-slots" style="display:flex;flex-direction:column;gap:8px;"></div>
      <div class="pill toggle-pill">
        <div class="toggle-left">
          <span>Аккаунты</span>
          <span class="count-badge" hidden>0</span>
        </div>
        <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </div>
      <div class="drawer">
        <div class="scroll-list"></div>
        <div class="pill add-pill">
          <span class="plus">+</span>
          <span>Добавить аккаунт</span>
        </div>
      </div>
    </div>
  `;

  const stack = shadow.querySelector('.stack');
  const mainSlots = shadow.querySelector('.main-slots');
  const togglePill = shadow.querySelector('.toggle-pill');
  const countBadge = shadow.querySelector('.count-badge');
  const chevron = shadow.querySelector('.chevron');
  const drawer = shadow.querySelector('.drawer');
  const scrollList = shadow.querySelector('.scroll-list');
  const addPill = shadow.querySelector('.add-pill');

  let drawerOpen = false;
  togglePill.addEventListener('click', () => {
    drawerOpen = !drawerOpen;
    drawer.classList.toggle('open', drawerOpen);
    chevron.classList.toggle('open', drawerOpen);
  });

  addPill.addEventListener('click', () => {
    void fc.addAccountSlot();
  });

  function mount() {
    const parent = document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body;
    if (parent && host.parentElement !== parent) parent.append(host);
  }
  document.addEventListener('fullscreenchange', mount);
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });

  // Извлекаем голову скина (img или canvas) и шрифт ника прямо из блока профиля лаунчера
  function detectProfileFromDom() {
    try {
      const btns = [...document.querySelectorAll('button, a')];
      const hasLoginBtn = btns.some((el) => {
        const t = (el.textContent || '').trim();
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && /^(войти через twitch|войти)$/i.test(t);
      });
      if (hasLoginBtn) return { authorized: false };

      const skinBtn = btns.find((el) => /сменить скин/i.test((el.textContent || '').trim()));
      if (skinBtn) {
        // Поднимаемся на 1–2 уровня, чтобы охватить и голову скина, и сам ник
        let box = skinBtn.parentElement;
        if (box && !box.querySelector('img, canvas') && box.parentElement) {
          box = box.parentElement;
        }
        if (box && !box.querySelector('img, canvas') && box.parentElement) {
          box = box.parentElement;
        }

        let avatar = '';
        if (box) {
          const img = box.querySelector('img');
          if (img && img.src) {
            avatar = img.src;
          } else {
            const cv = box.querySelector('canvas');
            if (cv && cv.width > 0 && cv.height > 0) {
              try {
                avatar = cv.toDataURL('image/png');
              } catch {}
            }
          }
        }

        // Ищем текст ника и сразу копируем его шрифт
        let label = 'Игрок';
        let nickFont = '';
        const textEls = [...(box ? box.querySelectorAll('*') : [])].filter((el) => {
          if (el.childElementCount !== 0) return false;
          const t = (el.textContent || '').trim();
          return (
            t.length >= 2 &&
            t.length <= 40 &&
            !/^(сменить скин|войти в мир|выйти|настройки|режим битвы|защита от запреток)/i.test(t)
          );
        });

        if (textEls.length > 0) {
          label = textEls[0].textContent.trim();
          try {
            const cs = getComputedStyle(textEls[0]);
            if (cs && cs.fontFamily) {
              nickFont = cs.fontFamily;
              host.style.setProperty('--fr-nick-font', nickFont);
            }
          } catch {}
        }

        return { authorized: true, label, avatar, nickFont };
      }

      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || '';
        if (/token|auth|session|user/i.test(k) && !k.startsWith('frstencil:')) {
          const val = localStorage.getItem(k) || '';
          if (val.length > 10) {
            try {
              const parsed = JSON.parse(val);
              const name =
                parsed?.email ||
                parsed?.username ||
                parsed?.nickname ||
                parsed?.name ||
                parsed?.user?.email ||
                parsed?.user?.username;
              if (typeof name === 'string' && name.trim()) {
                return { authorized: true, label: name.trim(), avatar: parsed?.avatar || parsed?.user?.avatar || '' };
              }
            } catch {}
            return { authorized: true, label: '', avatar: '' };
          }
        }
      }
    } catch {}
    return { authorized: false };
  }

  function createAccountPill(acc, isActive, compact = false) {
    const card = document.createElement('div');
    card.className = 'pill' + (isActive ? ' active' : '') + (compact ? ' compact' : '');
    card.title = isActive ? 'Текущий аккаунт' : 'Переключиться на этот аккаунт';

    const av = document.createElement('div');
    if (acc.avatar) {
      av.className = 'avatar';
      const img = document.createElement('img');
      img.src = acc.avatar;
      av.append(img);
    } else {
      // Без круглой буквы: если скин ещё не подтянулся, блок скрыт
      av.className = 'avatar empty';
    }

    const nick = document.createElement('div');
    nick.className = 'nick';
    nick.textContent = acc.label || 'Ожидание входа...';

    const logout = document.createElement('button');
    logout.type = 'button';
    logout.className = 'logout-btn';
    logout.title = 'Выйти из аккаунта';
    logout.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
        <polyline points="16 17 21 12 16 7"/>
        <line x1="21" y1="12" x2="9" y2="12"/>
      </svg>
    `;
    logout.addEventListener('click', (e) => {
      e.stopPropagation();
      void fc.removeAccount(acc.id);
    });

    card.addEventListener('click', () => {
      if (!isActive) void fc.switchAccount(acc.id);
    });

    card.append(av, nick, logout);
    return card;
  }

  let lastSnapshot = '';
  async function syncAndRender() {
    if (!isLauncherMenuVisible()) {
      stack.classList.add('hidden');
      return;
    }
    stack.classList.remove('hidden');

    let st = await fc.getAccounts();
    if (!st) return;

    const detected = detectProfileFromDom();
    const activeAcc = st.accounts.find((a) => a.id === st.activeId);
    if (activeAcc && detected.authorized) {
      const nextLabel = detected.label || activeAcc.label || 'Аккаунт';
      const nextAvatar = detected.avatar || activeAcc.avatar || '';
      const needUpdate =
        !activeAcc.authorized ||
        (detected.label && activeAcc.label !== detected.label) ||
        (detected.avatar && activeAcc.avatar !== detected.avatar);

      if (needUpdate) {
        st = await fc.updateAccountInfo(activeAcc.id, {
          authorized: true,
          label: nextLabel,
          avatar: nextAvatar,
        });
      }
    }

    const snap = JSON.stringify(st);
    if (snap === lastSnapshot) return;
    lastSnapshot = snap;

    mainSlots.innerHTML = '';
    scrollList.innerHTML = '';

    const all = st.accounts || [];
    const primary = all.slice(0, 2);
    const extra = all.slice(2);

    for (const acc of primary) {
      const label = acc.authorized ? acc.label : 'Войдите в аккаунт...';
      mainSlots.append(createAccountPill({ ...acc, label }, acc.id === st.activeId, false));
    }

    if (all.length > 0) {
      countBadge.textContent = String(all.length);
      countBadge.hidden = false;
    } else {
      countBadge.hidden = true;
    }

    if (extra.length > 0) {
      for (const acc of extra) {
        const label = acc.authorized ? acc.label : 'Войдите в аккаунт...';
        scrollList.append(createAccountPill({ ...acc, label }, acc.id === st.activeId, true));
      }
    } else {
      const hint = document.createElement('div');
      hint.className = 'empty-hint';
      hint.textContent = 'Нажмите «+ Добавить аккаунт» ниже';
      scrollList.append(hint);
    }
  }

  setInterval(() => {
    void syncAndRender();
  }, 600);
  void syncAndRender();
})();