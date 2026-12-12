export function newUnitId(): string {
  return `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function resolveUnitIdentity(
  requested: string | undefined,
  data: object | undefined,
): { unitId: string; data: object | undefined } {
  const id = data && "id" in data ? data.id : undefined;
  if (id === undefined) {
    const unitId = requested ?? newUnitId();
    return { unitId, data: data === undefined ? undefined : { ...data, id: unitId } };
  }
  if (typeof id !== "string" || !id.trim()) throw new Error("Invalid Unit ID in data");
  if (requested !== undefined && requested !== id) {
    throw new Error(`Unit ID mismatch: requested ${requested}, received ${id}`);
  }
  return { unitId: id, data };
}
