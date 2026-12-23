import { useEffect, useState } from 'react';
import { Sparkle, Sparkles } from 'lucide-react';
import { Icon } from '../components/Icon';
import { Tooltip } from '../components/Tooltip';
import { useToast } from '../components/Toast';
import { audio } from '../audio/AudioController';
import { localData, LOCAL_KEYS } from '../infra/localData';
import { themeStore } from '../ui/themeStore';

type Level = 'full' | 'calm';

function readChoice(): Level | null {
  try {
    const stored = localData.get(LOCAL_KEYS.effects);
    return stored === 'full' || stored === 'calm' ? stored : null;
  } catch {
    return null; // storage blocked
  }
}

/**
 * How loud the board's effects are: <html data-fx="full|calm">. Until the
 * player presses the button the theme decides (Crown is calm, the others
 * full); a press is a choice and holds in every theme. The calm rules are a
 * chunk of their own (styles/fx-calm.css), loaded when first needed.
 */
export function EffectsToggle() {
  const toast = useToast();
  const [choice, setChoice] = useState(readChoice);
  const [theme, setTheme] = useState(() => themeStore.getResolved());
  useEffect(() => themeStore.subscribe(setTheme), []);
  const level: Level = choice ?? (theme === 'crown' ? 'calm' : 'full');
  const full = level === 'full';

  useEffect(() => {
    document.documentElement.dataset.fx = level;
    if (level === 'calm') void import('./styles/fx-calm.css').catch(() => {});
  }, [level]);

  function toggle() {
    const next: Level = full ? 'calm' : 'full';
    setChoice(next);
    try {
      localData.set(LOCAL_KEYS.effects, next);
    } catch {
      /* private mode: the choice lasts until a reload */
    }
    audio.play('click');
    toast.show(next === 'full' ? 'Full effects' : 'Calm effects: no shake, no flashes', 'info', 1500);
  }

  return (
    <Tooltip text={full ? 'Calm the board effects' : 'Full board effects'} side="bottom">
      <button
        type="button"
        className="header-action-btn"
        onClick={toggle}
        aria-pressed={full}
        aria-label="Full board effects"
      >
        <Icon icon={full ? Sparkles : Sparkle} size="md" aria-hidden />
      </button>
    </Tooltip>
  );
}
