export const directives = {
  rush: 'Pressure the opponent as early as possible.',
  'expand-wide': 'Take additional bases early and use the extra income to sustain your army.',
  'tech-first': 'Prioritize technology and take advantage of your timing window.',
  'mass-one-unit': 'Choose one unit for your faction and build your army around it.',
  balanced: 'Balance economy, technology, and military pressure.',
  free: 'Find any strategy that wins.',
};

export function strategyList(strategy, strategies) {
  if (strategy !== undefined && strategies !== undefined) throw new Error('Choose either --strategy or --strategies');
  const names = (strategies ?? strategy ?? 'free').split(',').map(name => name.trim());
  if ((strategy !== undefined && names.length !== 1) || names.some(name => !Object.hasOwn(directives, name))) {
    throw new Error('Choose a strategy from ' + Object.keys(directives).join(', '));
  }
  return names;
}

export const strategyAt = (names, index) => names[index % names.length];
