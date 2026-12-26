/** Small pure helpers behind the "more fun" touches: the Home greeting and the random pick. */

/** Greeting for the Home page, from the local hour (0–23). */
export function greetingFor(hour: number): string {
  if (hour >= 5 && hour <= 11) return 'Good morning';
  if (hour >= 12 && hour <= 17) return 'Good afternoon';
  if (hour >= 18 && hour <= 22) return 'Good evening';
  return 'Up late?';
}

/** A random element, or null for an empty list. `random` should return a value in [0, 1). */
export function pickRandom<T>(list: T[], random = Math.random): T | null {
  if (list.length === 0) return null;
  const i = Math.min(list.length - 1, Math.floor(random() * list.length));
  return list[i]!;
}
