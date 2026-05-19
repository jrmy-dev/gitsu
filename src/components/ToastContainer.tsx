// ToastContainer — stub for G1 shell pass
// Real implementation wired in G4 (Overlays pass)
// The existing Toast.tsx / ToastContainer is still used by legacy App.tsx paths;
// this export satisfies the new App.tsx import without breaking anything.
export { ToastContainer } from './Toast';
