// Navigation first in both home rows and the household history panel.
function titleActions(tv, episode) {
  return [
    {action: 'source', title: 'Общий поиск', subtitle: (episode ? episode + ' · ' : '') + 'Все озвучки, источники и торренты'},
    {action: 'open', title: 'Открыть карточку', subtitle: tv ? 'Описание, сезоны и актёры' : 'Описание и актёры'}
  ];
}
