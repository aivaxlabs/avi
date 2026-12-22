export function upsertMessage(items, item) {
  if (!item?.id) return items;

  const index = items.findIndex((current) => current.id === item.id);
  if (index !== -1 && items[index].createdAt === item.createdAt) {
    return items.with(index, item);
  }
  const next = index === -1 ? [...items, item] : items.with(index, item);
  return next.sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt));
}
