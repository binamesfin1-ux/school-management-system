import { useState, useEffect } from 'react';

// Mobile-only "collapse the stack" for the shell sidebars. On a phone the
// sidebar is a full-width header above the content; scrolling down on a long
// page leaves two thirds of the screen taken up by a static strip of links, so
// it slides away as you read and reappears the moment you scroll back up or
// reach the top of the page. Desktop (width > 900px) is untouched: the sidebar
// is a fixed rail there and never needs to move.
//
// The direction follows the platform convention: hide on scroll *down*, show on
// scroll *up*. Scrolling both directions by a hair under 8px is treated as
// noise so the header does not jitter.
export default function useMobileNavHidden() {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    let lastY = 0;
    let raf = 0;

    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const y = window.scrollY;
        if (y <= 40) {
          setHidden(false);
        } else if (y > lastY + 8) {
          setHidden(true);
        } else if (y < lastY - 8) {
          setHidden(false);
        }
        lastY = y;
      });
    };

    const apply = (mobile) => {
      if (mobile) {
        lastY = window.scrollY;
        window.addEventListener('scroll', onScroll, { passive: true });
      } else {
        window.removeEventListener('scroll', onScroll);
        setHidden(false);
      }
    };

    apply(mq.matches);
    const onMq = (e) => apply(e.matches);
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
    else mq.addListener(onMq);

    return () => {
      window.removeEventListener('scroll', onScroll);
      if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onMq);
      else mq.removeListener(onMq);
      cancelAnimationFrame(raf);
      setHidden(false);
    };
  }, []);

  return hidden;
}