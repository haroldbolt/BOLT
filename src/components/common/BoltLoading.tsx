import { useEffect, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { enableBoltStartupSound, isBoltStartupSoundEnabled, playBoltStartupThunder } from './boltStartupSound';

export function BoltLoading({ message }: { message: string }) {
  const [soundEnabled, setSoundEnabled] = useState(isBoltStartupSoundEnabled);

  return (
    <div className="bolt-loading">
      <div className="bolt-loading__badge" aria-hidden="true">
        <span className="bolt-loading__logo" />
        <span className="bolt-loading__bolt" />
      </div>
      <div className="bolt-loading__copy">
        <strong>Bolt Pets</strong>
        <p role="status">{message}</p>
      </div>
      <span className="bolt-loading__rail" aria-hidden="true" />
      <button
        type="button"
        className="bolt-loading__sound"
        disabled={soundEnabled}
        onClick={() => void enableBoltStartupSound().then(setSoundEnabled)}
      >
        <Volume2 size={16} aria-hidden="true" />
        {soundEnabled ? 'Sonido activado' : 'Activar sonido'}
      </button>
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
