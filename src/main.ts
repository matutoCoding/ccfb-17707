import './styles.css';
import { h, clear } from './ui/dom';
import { refreshState } from './ui/state';
import { seedDemoData } from './ui/seed';
import { renderInboundPage } from './pages/inbound';
import { renderInspectPage } from './pages/inspect';
import { renderPatternPage } from './pages/patterns';
import { renderNestPage } from './pages/nest';
import { renderPreviewPage } from './pages/preview';
import { renderStatsPage } from './pages/stats';

type Route = 'inbound' | 'inspect' | 'patterns' | 'nest' | 'preview' | 'stats';

const ROUTES: { id: Route; label: string; icon: string; title: string }[] = [
  { id: 'inbound', label: '皮料入库', icon: '📦', title: '皮料入库' },
  { id: 'inspect', label: '验皮标注', icon: '🔍', title: '验皮标注' },
  { id: 'patterns', label: '款式裁片', icon: '✂️', title: '款式裁片' },
  { id: 'nest', label: '智能排料', icon: '🧩', title: '智能排料' },
  { id: 'preview', label: '裁后预览', icon: '🛋️', title: '裁后预览（3D 沙发）' },
  { id: 'stats', label: '统计对比', icon: '📊', title: '利用率统计与版本对比' },
];

const renderers: Record<Route, (el: HTMLElement) => void> = {
  inbound: renderInboundPage,
  inspect: renderInspectPage,
  patterns: renderPatternPage,
  nest: renderNestPage,
  preview: renderPreviewPage,
  stats: renderStatsPage,
};

let currentRoute: Route = (location.hash.replace('#', '') as Route) || 'inbound';

function navigate(route: Route): void {
  currentRoute = route;
  location.hash = route;
  renderNav();
  const title = ROUTES.find((r) => r.id === route)!.title;
  document.getElementById('page-title')!.textContent = title;
  const page = document.getElementById('page')!;
  clear(page);
  renderers[route](page);
}

function renderNav(): void {
  const nav = document.getElementById('nav')!;
  clear(nav);
  for (const r of ROUTES) {
    nav.append(
      h(
        'button',
        {
          class: `nav-item ${r.id === currentRoute ? 'active' : ''}`,
          onclick: () => navigate(r.id),
        },
        [h('span', { class: 'nav-icon', text: r.icon }), document.createTextNode(r.label)],
      ),
    );
  }
}

window.addEventListener('hashchange', () => {
  const r = location.hash.replace('#', '') as Route;
  if (r && r !== currentRoute && ROUTES.some((x) => x.id === r)) navigate(r);
});

document.getElementById('btn-seed')!.addEventListener('click', async () => {
  await seedDemoData();
  await refreshState();
  navigate(currentRoute);
});

async function boot(): Promise<void> {
  await refreshState();
  if (!ROUTES.some((r) => r.id === currentRoute)) currentRoute = 'inbound';
  renderNav();
  navigate(currentRoute);
}

boot();
