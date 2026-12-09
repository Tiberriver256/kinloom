import type { Person } from '@kinloom/core';

export function isRedactedLivingPlaceholder(person: Pick<Person, 'is_living' | 'full_name'>): boolean {
  const trimmed = person.full_name.trim();
  return (person.is_living && trimmed === '') || trimmed === 'Living';
}
