// Navigation first in both home rows and the household history panel.
function titleActions(tv, episode) {
  return [
    {action: 'source', title: 'Все источники', subtitle: (episode ? episode + ' · ' : '') + 'Все озвучки, источники и торренты'},
    {action: 'open', title: 'Открыть карточку', subtitle: tv ? 'Описание, сезоны и актёры' : 'Описание и актёры'}
  ];
}

// Lampa reuses the Select header. Only style its replaceable text node so
// opening a different menu restores the native title without a global hook.
function drawActionTitle(scroll) {
  if (!scroll || typeof scroll.render !== 'function') return;
  var root = scroll.render(true);
  var menu = root && root.closest && root.closest('.selectbox');
  var heading = menu && menu.querySelector('.selectbox__title');
  if (!heading || !heading.textContent) return;
  var text = heading.textContent, label = document.createElement('span');
  label.textContent = text;
  label.title = text;
  label.style.cssText = 'display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;line-height:1.22;max-height:2.44em';
  if (text.length > 32) label.style.fontSize = '.72em';
  heading.textContent = '';
  heading.appendChild(label);
}
