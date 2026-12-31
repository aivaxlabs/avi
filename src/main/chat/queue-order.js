import {
  getMessage,
  updateQueuedMessageOrder,
} from '../database.js';

export function partitionPendingItems(items) {
  const steer = [];
  const queue = [];
  for (const item of items) {
    (getMessage(item.userMessageId)?.status === 'steered' ? steer : queue).push(item);
  }
  return { steer, queue };
}

export function orderPendingItems(items) {
  const { steer, queue } = partitionPendingItems(items);
  return [...steer, ...queue];
}

export function pendingOrder(items) {
  const { steer, queue } = partitionPendingItems(items);
  return {
    steerMessageIds: steer.map((item) => item.userMessageId),
    queuedMessageIds: queue.map((item) => item.userMessageId),
    messageIds: [...steer, ...queue].map((item) => item.userMessageId),
  };
}

export function pendingModelChanges(items, index, activeModel, registry) {
  const changes = new Map();
  if (index < 0 || index >= items.length - 1) return changes;

  const source = items[index];
  const previousModel = items[index - 1]?.model ?? activeModel;
  if (!source.model || source.model === previousModel) return changes;

  const supportedEfforts = new Set(registry.resolve(source.model)?.model.reasoning);
  const fallbackEffort = supportedEfforts.has(source.reasoningEffort) ? source.reasoningEffort : null;
  for (const item of items.slice(index + 1)) {
    if (item.model === source.model) continue;
    const effort = item.reasoningEffort;
    changes.set(item.userMessageId, {
      model: source.model,
      reasoningEffort: !effort || supportedEfforts.has(effort) ? effort : fallbackEffort,
    });
  }
  return changes;
}

export function persistPendingOrder(conversationId, items, modelChanges) {
  const order = pendingOrder(items);
  updateQueuedMessageOrder(conversationId, order, modelChanges);
  return order;
}

export function queueOrderEvent(order) {
  return { type: 'queue-order', ...order };
}

export function sameDirectoryBatch(items) {
  const boundary = items.findIndex((item, index) => index > 0 && getMessage(item.userMessageId)?.directoryChange);
  return boundary < 0 ? items : items.slice(0, boundary);
}

export function compatibleSteeredItems(items) {
  const steeredItems = sameDirectoryBatch(partitionPendingItems(items).steer);
  const first = steeredItems[0];
  if (!first) return [];
  const compatible = [];
  for (const item of steeredItems) {
    if (
      item.model !== first.model
      || item.reasoningEffort !== first.reasoningEffort
      || item.permissionMode !== first.permissionMode
      || item.workMode !== first.workMode
      || item.ultraMode !== first.ultraMode
      || item.goalId !== first.goalId
    ) break;
    compatible.push(item);
  }
  return compatible;
}
