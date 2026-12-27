// A thread is regrouped after every message, edit and older page. Most groups
// come out the same, so they keep their previous object: a group component
// whose props did not change is skipped by Vue, and an older page costs what
// its own messages cost instead of a re-render of everything already shown.

interface Keyed {
  key: string;
}

/** One calendar day of a thread: a section with its date. */
export interface ThreadDay<Group> extends Keyed {
  label: string;
  groups: Group[];
}

function sameItems(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => Object.is(item, right[index]));
}

function sameGroup(left: object, right: object): boolean {
  const known = new Map<string, unknown>(Object.entries(left));
  const entries: Array<[string, unknown]> = Object.entries(right);
  return (
    entries.length === known.size &&
    entries.every(([field, value]) => {
      const before = known.get(field);
      return Array.isArray(before) && Array.isArray(value) ? sameItems(before, value) : Object.is(before, value);
    })
  );
}

/** The new days, with every group equal to a previous one replaced by that previous object. */
export function keepGroups<Group extends Keyed>(
  previous: readonly ThreadDay<Group>[] | undefined,
  next: ThreadDay<Group>[]
): ThreadDay<Group>[] {
  if (!previous?.length) return next;
  const known = new Map(previous.flatMap((day) => day.groups.map((group) => [group.key, group] as const)));
  for (const day of next) {
    day.groups = day.groups.map((group) => {
      const before = known.get(group.key);
      return before && sameGroup(before, group) ? before : group;
    });
  }
  return next;
}
