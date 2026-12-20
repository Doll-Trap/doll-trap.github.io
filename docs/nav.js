(function () {
  const nav = document.querySelector('nav:not(.sidebar-nav)');
  if (!nav) return;

  // Wrap all nav links (not loginNavBtn) into a collapsible drawer
  const links = Array.from(nav.querySelectorAll('a:not(#loginNavBtn)'));

  const group = document.createElement('div');
  group.className = 'nav-links';
  links.forEach(l => group.appendChild(l));
  nav.insertBefore(group, nav.firstChild);

  // Backdrop overlay
  const overlay = document.createElement('div');
  overlay.className = 'nav-overlay';
  document.body.appendChild(overlay);

  // Hamburger button
  const burger = document.createElement('button');
  burger.className = 'nav-hamburger';
  burger.setAttribute('aria-label', 'Menu');
  burger.innerHTML = '&#9776;';
  nav.insertBefore(burger, group);

  function openMenu() {
    group.classList.add('open');
    overlay.classList.add('open');
    burger.innerHTML = '&#10005;';
  }

  function closeMenu() {
    group.classList.remove('open');
    overlay.classList.remove('open');
    burger.innerHTML = '&#9776;';
  }

  burger.addEventListener('click', () => {
    group.classList.contains('open') ? closeMenu() : openMenu();
  });

  // Close when a link is tapped
  group.addEventListener('click', closeMenu);

  // Close when overlay is tapped
  overlay.addEventListener('click', closeMenu);
})();
