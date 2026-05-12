import { createSignal } from 'solid-js';

const SEEN_KEY = 'gitsu_onboarding_v1_seen';

export const [showOnboarding, setShowOnboarding] = createSignal(false);
export const [onboardingStep, setOnboardingStep] = createSignal(0);

export function initOnboarding(): void {
  if (!localStorage.getItem(SEEN_KEY)) {
    setShowOnboarding(true);
    setOnboardingStep(0);
  }
}

export function completeOnboarding(): void {
  localStorage.setItem(SEEN_KEY, 'true');
  setShowOnboarding(false);
}

export const skipOnboarding = completeOnboarding;
