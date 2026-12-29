import { useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AppearanceMenu from '@/components/layout/AppearanceMenu';
import '@/styles/look-fonts';
// The module, not the barrel: Home needs only the grain, not every primitive.
import { Grain } from '@/components/ui/Stage';
import './home/home.css';
import sectionsRaw from './home/sections.html?raw';
import footerHtml from './home/footer.html?raw';
import { HERO_IMAGE, HERO_IMAGE_TALL, PORTRAIT, IS_PHONE } from './home/preload';
import { fillImages } from './home/images';
import { useDesktopViewport } from './home/desktopViewport';
import { useMediaQuery } from '@/hooks/useResponsive';

const sectionsHtml = fillImages(sectionsRaw);

/*
 * Phones get the laptop layout scaled down to about a third (see home/desktopViewport.js), so the
 * page's small print becomes hard to read. Media queries cannot tell them apart (the layout is
 * 1280px wide everywhere), but `screen` still reports the device's own size: a short side under
 * 600 CSS px is a phone; tablets start at 744 and laptops never qualify, whatever their window
 * size. home.css raises only the small text under [data-device="phone"]; the layout is untouched.
 * Read once at module load, so the first paint and the motion runtime already see the final sizes.
 */

/*
 * Mallakhamb Competition: the landing page.
 *
 * The first screen (masthead, hero and role portal) is plain React: real <Link>s to every login and
 * register route, the app's Light/Dark switch, and nothing that waits for JavaScript beyond React
 * itself. Everything below it is a scroll-driven document: static markup (home/sections.html,
 * home/footer.html) that React renders once and never re-renders, animated by the motion runtime
 * in home/runtime, which loads after the first screen has painted. Pinned scenes, SplitText and the
 * stingers change that markup, so leaving the page puts the pristine copy back, which also keeps
 * StrictMode's double mount honest.
 *
 * The page is a dark "broadcast" design in every appearance. The switch still sits in the masthead
 * so a choice made here carries to the rest of the site.
 */

const ROLES = [
  { key: 'player', name: 'Player', desc: 'Register, join a team, compete.', login: '/player/login', register: '/player/register' },
  { key: 'coach', name: 'Coach', desc: 'Build your team and pay entry fees.', login: '/coach/login', register: '/coach/register' },
  { key: 'judge', name: 'Judge', desc: 'Score on a digital slip from your panel seat.', login: '/judge/login', register: '/judge/register' },
  { key: 'admin', name: 'Admin', desc: 'Run competitions, panels and results.', login: '/admin/login', register: null },
];

const PoleMark = (props) => (
  <svg viewBox="0 0 20 60" aria-hidden="true" {...props}>
    <path d="M10 0c2.8 0 4.5 2.2 4.5 5 0 2.6-1.5 4.6-2.5 5v3h1.5L16 60H4l2.5-47H8v-3C7 9.6 5.5 7.6 5.5 5 5.5 2.2 7.2 0 10 0z" />
  </svg>
);

const Home = () => {
  const pageRef = useRef(null);
  const sectionsRef = useRef(null);
  const footerRef = useRef(null);
  const navigate = useNavigate();
  useDesktopViewport();
  // Upright screens get the tall hero (home.css explains). Chosen here rather than by a <picture>
  // source: React sets an <img>'s src before its <picture> exists, and WebKit starts that download
  // at once, so iPhones fetched both photos. The first render already reads the orientation.
  const heroImage = useMediaQuery(PORTRAIT) ? HERO_IMAGE_TALL : HERO_IMAGE;

  // The motion runtime: fetched once the browser is idle after the first paint.
  useEffect(() => {
    let destroy = null;
    let dead = false;
    const idle = window.requestIdleCallback ? (cb) => window.requestIdleCallback(cb, { timeout: 1200 }) : (cb) => setTimeout(cb, 60);
    const cancel = window.cancelIdleCallback || clearTimeout;
    const id = idle(() => {
      import('./home/runtime')
        .then(({ bootHome }) => { if (!dead && pageRef.current) destroy = bootHome(pageRef.current); })
        .catch((err) => console.error('[home] the motion runtime failed to load; the page stays static.', err));
    });
    return () => {
      dead = true;
      cancel(id);
      if (destroy) destroy();
      if (sectionsRef.current) sectionsRef.current.innerHTML = sectionsHtml;
      if (footerRef.current) footerRef.current.innerHTML = footerHtml;
    };
  }, []);

  // In-app links inside the static markup navigate without a page reload, like a <Link>.
  useEffect(() => {
    const zones = [sectionsRef.current, footerRef.current].filter(Boolean);
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target.closest('a[href]');
      if (!a || a.target) return;
      const href = a.getAttribute('href');
      if (!href.startsWith('/') || href.startsWith('//')) return;
      e.preventDefault();
      navigate(href);
    };
    zones.forEach((z) => z.addEventListener('click', onClick));
    return () => zones.forEach((z) => z.removeEventListener('click', onClick));
  }, [navigate]);

  return (
    <div className="mk-home" data-look="prime-time" data-appearance="dark" data-device={IS_PHONE ? 'phone' : undefined} ref={pageRef}>
      <a className="skip" href="#main">Skip to content</a>
      <Grain />

      <header className="masthead">
        <nav className="masthead__nav" aria-label="Primary">
          <Link className="brand" to="/" aria-label="Mallakhamb Competition">
            <PoleMark />
            <span>Mallakhamb Competition</span>
          </Link>
          <ul className="masthead__links">
            <li className="opt"><a href="#name">The sport</a></li>
            <li className="opt"><a href="#apparatus">Apparatus</a></li>
            <li className="opt"><a href="#code">Scoring</a></li>
            <li><Link className="live-link" to="/scores"><span className="dot" aria-hidden="true" />Live scores</Link></li>
            <li className="masthead__appearance"><AppearanceMenu /></li>
          </ul>
        </nav>
      </header>

      <main id="main">
        {/* BLOCK 1: the static portal. No motion; usable at first paint. */}
        <section className="hero" aria-labelledby="hero-title">
          <img
            className="hero__img"
            src={heroImage.src}
            width={heroImage.width}
            height={heroImage.height}
            fetchPriority="high"
            decoding="async"
            alt="Performers balance on the tops of several poles on a dark stage under spotlight beams, a large moon projected behind them."
          />
          <div className="hero__scrim" aria-hidden="true" />
          <div className="hero__copy">
            <div className="lockup">
              <h1 id="hero-title" className="hero__title"><span className="l1">Mallakhamb</span> <span className="l2">Competition</span></h1>
              <div className="hero__aside">
                <p className="hero__deva" lang="mr">मल्लखांब</p>
                <p className="hero__tag">Registration, judging and live results for pole, hanging pole and rope Mallakhamb.</p>
                <Link className="ui-btn ui-btn--line ui-btn--lg hero__host" to="/host-competition">Host a competition</Link>
              </div>
            </div>
          </div>
          <nav className="portal" aria-labelledby="portal-h">
            <div className="portal__tab">
              <h2 id="portal-h" className="portal__h">Log in or register</h2>
              <p>Pick your role to continue.</p>
            </div>
            <Link className="portal__live" to="/scores"><span className="dot" aria-hidden="true" />Live scores</Link>
            {ROLES.map((role) => (
              <div className={`role role--${role.key}`} key={role.key}>
                <h3 className="role__name">{role.name}</h3>
                <p className="role__desc">{role.desc}</p>
                <div className="role__acts">
                  <Link className="ui-btn ui-btn--solid ui-btn--lg" to={role.login} aria-label={`${role.name} — Log in`}>Log in</Link>
                  {role.register && (
                    <Link className="ui-btn ui-btn--line ui-btn--lg" to={role.register} aria-label={`${role.name} — Register`}>Register</Link>
                  )}
                </div>
              </div>
            ))}
          </nav>
        </section>

        {/* Below the fold: the scroll-driven document (static markup, animated by home/runtime). */}
        <div className="mk-home__sections" ref={sectionsRef} dangerouslySetInnerHTML={{ __html: sectionsHtml }} />
      </main>

      <div className="mk-home__footer" ref={footerRef} dangerouslySetInnerHTML={{ __html: footerHtml }} />
    </div>
  );
};

export default Home;
