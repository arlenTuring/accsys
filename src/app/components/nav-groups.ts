import { useSyncExternalStore } from 'react';

// The form groups each employee left open in the side menu. All start closed.
// shortcut: kept in this browser only; move to the database if it must follow people between devices.
const keyOf = (employeeId: string) => `accsys.nav.open-groups.${employeeId}`;
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

export function readOpenGroups(employeeId: string): string {
  const key = keyOf(employeeId);
  if (!memory.has(key)) {
    try {
      memory.set(key, window.localStorage.getItem(key) ?? '');
    } catch {
      memory.set(key, ''); // Storage is blocked: remembered until the page is closed.
    }
  }
  return memory.get(key)!;
}

export function toggleOpenGroup(employeeId: string, groupId: string): void {
  const open = new Set(readOpenGroups(employeeId).split(',').filter(Boolean));
  if (!open.delete(groupId)) open.add(groupId);
  const value = [...open].join(',');
  memory.set(keyOf(employeeId), value);
  try {
    window.localStorage.setItem(keyOf(employeeId), value);
  } catch {
    // See readOpenGroups.
  }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useOpenGroups(employeeId: string): string[] {
  return useSyncExternalStore(subscribe, () => readOpenGroups(employeeId), () => '').split(',');
}
