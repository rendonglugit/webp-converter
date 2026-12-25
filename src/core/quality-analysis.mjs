// Visible RGB error on BOTH black and white backgrounds, including alpha.
// The transparent-pixel score prevents small translucent edges from being
// overwhelmed by a large opaque background. This is a guard, not a perceptual guarantee.
export function analyzeQuality(original, mapped) {
  let sum = 0, edgeSum = 0, edges = 0;
  for (let i = 0; i < original.length; i += 4) {
    const a = original[i + 3] / 255, b = mapped[i + 3] / 255;
    let error = 0;
    for (let c = 0; c < 3; c++) {
      const black = original[i + c] * a - mapped[i + c] * b;
      const white = black + 255 * (b - a);
      error += Math.max(black * black, white * white);
    }
    sum += error;
    if ((a > 0 && a < 1) || (b > 0 && b < 1) || a !== b) {
      edgeSum += error; edges++;
    }
  }
  const score = (error, pixels) => pixels ? 100 * (1 - Math.sqrt(error / (pixels * 3)) / 255) : 100;
  return Math.min(score(sum, original.length / 4), score(edgeSum, edges));
}
