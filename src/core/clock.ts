import { uniform } from 'three/tsl';

/** The render clock in seconds. Everything that moves reads this, never wall time, so frame N always renders the same. */
export const uTime = uniform(0);
/** Output height / 720. Multiply every pixel-sized parameter by it so a 4K export matches the 720p preview. */
export const uRes = uniform(1);
