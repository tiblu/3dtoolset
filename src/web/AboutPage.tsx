import { useLayoutEffect } from 'preact/hooks';
import { BUILD, buildDay, commitLabel, COMPONENTS, NO_WARRANTY, REPO_URL, sourceUrl, VERSION } from '../core/about.ts';
import { IconCode, IconLogo } from './icons.tsx';

const ext = { target: '_blank', rel: 'noopener' };

/** #/about: version, licence, no-warranty notice and what the app is built with. */
export function AboutPage() {
  const commit = commitLabel();
  // on a phone the whole page scrolls, so a scrolled Home would open this half-way down
  useLayoutEffect(() => { scrollTo(0, 0); }, []);
  return (
    <main class="home about">
      <div class="about-head">
        <IconLogo size={40} />
        <div>
          <h1>About 3D Toolset</h1>
          <div class="mono small muted">
            Version {VERSION}{BUILD && <> · built {buildDay(BUILD.date)}</>}{commit && <> from <a href={sourceUrl()} {...ext}>{commit}</a></>}
          </div>
        </div>
      </div>
      <p>3D Toolset is free software: you can share it and change it under the terms of the <a href="./LICENSE.txt" {...ext}>GNU General Public License</a>, version 3 or (at your option) any later version.</p>
      <div class="about-warranty"><strong>No warranty.</strong> {NO_WARRANTY}</div>
      <div class="about-links">
        <a class="btn" href={sourceUrl()} {...ext}><IconCode />Source code</a>
        <a class="btn" href="./LICENSE.txt" {...ext}>Licence text</a>
        <a class="btn" href={`${REPO_URL}/issues`} {...ext}>Report a problem</a>
      </div>
      <p>Everything runs in this browser. Files are never uploaded.</p>
      <section aria-labelledby="built-with">
        <h2 id="built-with">Built with</h2>
        <table class="about-parts">
          <thead class="sr-only"><tr><th>Component</th><th>Used for</th><th>Licence</th></tr></thead>
          <tbody>
            {COMPONENTS.map((c) => (
              <tr key={c.name}><td><a class="mono" href={c.url} {...ext}>{c.name}</a></td><td class="muted">{c.use}</td><td>{c.licence}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
