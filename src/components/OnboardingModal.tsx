import { createMemo, createEffect, onCleanup, For, Show } from 'solid-js';
import {
  showOnboarding,
  onboardingStep,
  setOnboardingStep,
  completeOnboarding,
  skipOnboarding,
} from '../stores/onboardingStore';
import { openModal } from '../stores/appStore';
import { shortcutHint } from '../shortcuts';

const STEPS = [
  {
    emoji: '🦑',
    title: 'Welcome to Gitsu',
    description: "A blazing-fast, AI-augmented Git client. Let's get you started!",
  },
  {
    emoji: '📁',
    title: 'Open a Repository',
    description:
      'Click + in the tab bar, or drop a folder onto the window, to open a Git repository. Each repository gets its own tab.',
  },
  {
    emoji: '📊',
    title: 'Explore Your History',
    description:
      'The graph shows all your commits and branches. Click any commit to inspect its diff and details.',
  },
  {
    emoji: '💾',
    title: 'Stage & Commit',
    description:
      'See changes in the right panel. Stage files, write a message, and commit. The ✨ button generates AI commit messages.',
  },
  {
    emoji: '⌨️',
    title: 'Keyboard Shortcuts',
    // Filled at render time from the live shortcut table (platform-specific keys).
    description: '',
  },
  {
    emoji: '🚀',
    title: "You're Ready!",
    description: 'Open a repository to start. Settings (gear icon) has themes, Git identity, AI and account connections.',
  },
] as const;

export function OnboardingModal() {
  const step = createMemo(() => STEPS[onboardingStep()]);
  const isLast = createMemo(() => onboardingStep() === STEPS.length - 1);

  createEffect(() => {
    if (!showOnboarding()) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') skipOnboarding();
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });

  const shortcutText = () => [
    `${shortcutHint('openRepo')}: open a repository`,
    `${shortcutHint('search')}: search / ask AI`,
    `${shortcutHint('fetch')} · ${shortcutHint('pull')} · ${shortcutHint('push')}: fetch · pull · push`,
    `${shortcutHint('terminal')}: toggle terminal`,
    `${shortcutHint('settings')}: settings`,
  ].join('\n');

  const handleNext = () => {
    if (isLast()) {
      completeOnboarding();
      openModal('repo-picker');
    } else {
      setOnboardingStep((s) => s + 1);
    }
  };

  const handlePrev = () => {
    setOnboardingStep((s) => Math.max(0, s - 1));
  };

  return (
    <Show when={showOnboarding()}>
      <div
        style={{
          position: 'fixed', inset: 0, 'z-index': 8000,
          background: 'oklch(0 0 0 / 0.7)',
          display: 'flex', 'align-items': 'center', 'justify-content': 'center',
        }}
        onClick={(e) => { if (e.target === e.currentTarget) skipOnboarding(); }}
        role="dialog"
        aria-modal="true"
        aria-label="Welcome to Gitsu"
        class="onboarding-backdrop"
      >
        <div
          style={{
            background: 'var(--bg-2)', border: '1px solid var(--border-strong)',
            'border-radius': '12px', padding: '40px 32px 28px',
            'max-width': '480px', width: '100%',
            'box-shadow': 'var(--shadow-pop)',
            display: 'flex', 'flex-direction': 'column', 'align-items': 'center',
            gap: '12px',
          }}
        >
          {/* Emoji */}
          <div style={{ 'font-size': '52px', 'line-height': '1' }}>{step().emoji}</div>

          {/* Title */}
          <h2 style={{
            margin: '0', 'font-size': '18px', 'font-weight': '700',
            color: 'var(--fg)', 'text-align': 'center',
          }}>
            {step().title}
          </h2>

          {/* Description */}
          <p style={{
            margin: '0', 'font-size': '13px', color: 'var(--fg-3)',
            'text-align': 'center', 'line-height': '1.6',
            'white-space': 'pre-line', 'max-width': '360px',
          }}>
            {step().description || shortcutText()}
          </p>

          {/* Progress dots */}
          <div style={{ display: 'flex', gap: '5px', margin: '8px 0' }}>
            <For each={[...STEPS]}>
              {(_, i) => (
                <div
                  style={{
                    width: i() === onboardingStep() ? '16px' : '6px',
                    height: '6px',
                    'border-radius': '3px',
                    background: i() <= onboardingStep() ? 'var(--accent)' : 'var(--border-strong)',
                    transition: 'all 0.2s',
                  }}
                />
              )}
            </For>
          </div>

          {/* Buttons */}
          <div style={{ display: 'flex', gap: '8px', 'margin-top': '4px' }}>
            <Show when={onboardingStep() > 0}>
              <button
                onClick={handlePrev}
                style={{
                  padding: '7px 16px', background: 'var(--bg-2)', border: '1px solid var(--border-strong)',
                  'border-radius': '5px', color: 'var(--fg-2)', 'font-size': '13px', cursor: 'pointer',
                }}
              >
                Back
              </button>
            </Show>

            <button
              onClick={skipOnboarding}
              style={{
                padding: '7px 16px', background: 'none', border: '1px solid var(--border-strong)',
                'border-radius': '5px', color: 'var(--fg-4)', 'font-size': '13px', cursor: 'pointer',
              }}
            >
              Skip
            </button>

            <button
              onClick={handleNext}
              style={{
                padding: '7px 18px', background: 'var(--accent)', border: 'none',
                'border-radius': '5px', color: 'white', 'font-size': '13px',
                cursor: 'pointer', 'font-weight': '600',
              }}
            >
              {isLast() ? 'Open a repository' : 'Next →'}
            </button>
          </div>

          {/* Step counter */}
          <p style={{ margin: '0', 'font-size': '11px', color: 'var(--fg-4)' }}>
            {onboardingStep() + 1} / {STEPS.length}
          </p>
        </div>
      </div>
    </Show>
  );
}
