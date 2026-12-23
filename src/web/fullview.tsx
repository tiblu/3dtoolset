/**
 * Full screen for the model on phones and tablets: only the view and its tools stay. The page
 * hides its own bars with the `full-view` class (styles.css) and asks the browser to hide its
 * bars and the system's. iPhones don't allow that for a page, so there the view fills the window.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { IconCollapse, IconExpand } from './icons.tsx';

export function FullViewButton() {
  const [on, setOn] = useState(false);
  const scrolled = useRef(0);

  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    root.classList.add('full-view');
    // the system's Back, a swipe or Esc also leave full screen
    const left = () => { if (!document.fullscreenElement) setOn(false); };
    document.addEventListener('fullscreenchange', left);
    return () => {
      document.removeEventListener('fullscreenchange', left);
      root.classList.remove('full-view');
      scrollTo(0, scrolled.current);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [on]);

  const toggle = () => {
    if (!on) scrolled.current = scrollY;
    setOn(!on);
    // asked for here, not in the effect: browsers allow it only while handling the tap
    if (!on) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  };

  const label = on ? 'Leave full screen' : 'Full screen';
  return (
    <button type="button" class="full-btn floating" aria-pressed={on} aria-label={label} title={label} onClick={toggle}>
      {on ? <IconCollapse /> : <IconExpand />}
    </button>
  );
}
