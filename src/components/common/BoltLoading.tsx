import { useEffect } from 'react';
import { playBoltStartupThunder, prepareBoltStartupAudio } from './boltStartupSound';

export function BoltLoading() {
  return (
    <div className="bolt-loading" onPointerUp={prepareBoltStartupAudio}>
      <div className="bolt-loading__badge" aria-hidden="true">
        <span className="bolt-loading__logo" />
        <span className="bolt-loading__bolt" />
      </div>
      <strong className="bolt-loading__brand">Bolt Pets</strong>
      <span className="sr-only" role="status">Cargando BOLT Cliente</span>
      <span className="bolt-loading__rail" aria-hidden="true" />
    </div>
  );
}

export function BoltReadyStrike({ onComplete }: { onComplete: () => void }) {
  useEffect(playBoltStartupThunder, []);

  return (
    <div
      className="bolt-ready-strike"
      aria-hidden="true"
      onAnimationEnd={event => {
        if (event.target === event.currentTarget) onComplete();
      }}
    >
      <span className="bolt-ready-strike__bolt" />
    </div>
  );
}
