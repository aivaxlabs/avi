import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ScrollFollow } from './scroll-follow.js';

export function useStreamingAutoScroll({
  scrollKey,
  isRunning,
  resetKey,
  focusKey,
  focusReady = true,
  prependKey,
}) {
  const scrollRef = useRef(null);
  const followRef = useRef(null);
  const previousScrollKeyRef = useRef(scrollKey);
  const previousResetKeyRef = useRef();
  const previousFocusKeyRef = useRef(focusKey);
  const pendingRunFocusKeyRef = useRef(null);
  const focusPendingRef = useRef(false);
  const initialScrollPendingRef = useRef(true);
  const continueFollowingAfterFocusRef = useRef(false);
  const recenterFrameRef = useRef(null);
  const prependRestoreRef = useRef(null);
  const prependFrameRef = useRef(null);
  const prependResetKeyRef = useRef();
  const frameResetKeyRef = useRef(resetKey);
  const wasRunningRef = useRef(false);

  useLayoutEffect(() => {
    const scrollElement = scrollRef.current;
    if (!scrollElement) return undefined;
    const follow = new ScrollFollow(scrollElement);
    followRef.current = follow;
    initialScrollPendingRef.current = true;
    return () => {
      if (recenterFrameRef.current !== null) cancelAnimationFrame(recenterFrameRef.current);
      if (prependFrameRef.current !== null) cancelAnimationFrame(prependFrameRef.current);
      recenterFrameRef.current = null;
      prependFrameRef.current = null;
      prependRestoreRef.current = null;
      prependResetKeyRef.current = undefined;
      followRef.current = null;
      follow.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    if (frameResetKeyRef.current === resetKey) return;
    frameResetKeyRef.current = resetKey;
    if (recenterFrameRef.current !== null) cancelAnimationFrame(recenterFrameRef.current);
    if (prependFrameRef.current !== null) cancelAnimationFrame(prependFrameRef.current);
    recenterFrameRef.current = null;
    prependFrameRef.current = null;
    prependRestoreRef.current = null;
    prependResetKeyRef.current = undefined;
  }, [resetKey]);

  useLayoutEffect(() => {
    const follow = followRef.current;
    const scrollElement = scrollRef.current;
    if (!follow || !scrollElement) return;

    const focusChanged = focusKey !== previousFocusKeyRef.current;
    previousFocusKeyRef.current = focusKey;
    if (resetKey !== previousResetKeyRef.current) {
      previousResetKeyRef.current = resetKey;
      initialScrollPendingRef.current = true;
      focusPendingRef.current = false;
      continueFollowingAfterFocusRef.current = false;
      pendingRunFocusKeyRef.current = null;
    }

    if (initialScrollPendingRef.current) {
      previousScrollKeyRef.current = scrollKey;
      wasRunningRef.current = isRunning;
      if (focusReady) {
        initialScrollPendingRef.current = false;
        follow.setFollowing(true);
        follow.jumpToBottom();
      }
      return;
    }

    if (focusChanged) {
      focusPendingRef.current = focusKey !== undefined;
      continueFollowingAfterFocusRef.current = isRunning;
    }

    if (focusPendingRef.current && focusReady) {
      focusPendingRef.current = false;
      const target = focusKey
        ? [...scrollElement.querySelectorAll('[data-message-id]')]
          .find((element) => element.dataset.messageId === focusKey)
        : null;
      if (target) {
        if (focusChanged) {
          wasRunningRef.current = isRunning;
          pendingRunFocusKeyRef.current = isRunning ? null : focusKey;
        }
        previousScrollKeyRef.current = scrollKey;
        follow.alignStart(target);
        follow.setFollowing(false);
        if (recenterFrameRef.current !== null) cancelAnimationFrame(recenterFrameRef.current);
        const targetResetKey = resetKey;
        recenterFrameRef.current = requestAnimationFrame(() => {
          recenterFrameRef.current = null;
          if (frameResetKeyRef.current !== targetResetKey) return;
          follow.alignStart(target);
          follow.setFollowing(continueFollowingAfterFocusRef.current);
        });
      }
    }
  }, [focusKey, focusReady, isRunning, resetKey, scrollKey]);

  const prepareForPrepend = useCallback(() => {
    const follow = followRef.current;
    const scrollElement = scrollRef.current;
    if (
      !follow
      || !scrollElement
      || prependRestoreRef.current
      || prependFrameRef.current !== null
    ) return false;
    const scrollRect = scrollElement.getBoundingClientRect();
    const target = [...scrollElement.querySelectorAll('[data-message-id]')]
      .find((element) => element.getBoundingClientRect().bottom > scrollRect.top);
    if (!target) return false;
    prependRestoreRef.current = follow.preserveAnchor(target);
    prependResetKeyRef.current = resetKey;
    return true;
  }, [resetKey]);

  useLayoutEffect(() => {
    const restore = prependRestoreRef.current;
    const restoreResetKey = prependResetKeyRef.current;
    if (!restore) return;
    prependRestoreRef.current = null;
    prependResetKeyRef.current = undefined;
    if (restoreResetKey !== resetKey) return;
    restore();
    if (prependFrameRef.current !== null) cancelAnimationFrame(prependFrameRef.current);
    prependFrameRef.current = requestAnimationFrame(() => {
      prependFrameRef.current = null;
      if (frameResetKeyRef.current !== restoreResetKey) return;
      restore();
    });
  }, [prependKey, resetKey]);

  useEffect(() => {
    if (isRunning && !wasRunningRef.current) {
      if (focusKey === undefined) {
        followRef.current?.setFollowing(true);
        followRef.current?.jumpToBottom();
      } else if (focusKey !== null && pendingRunFocusKeyRef.current === focusKey) {
        pendingRunFocusKeyRef.current = null;
        continueFollowingAfterFocusRef.current = true;
        followRef.current?.setFollowing(true);
      } else {
        // Since 2026-12-09, background runs chase only if already following; jumping would discard the focus reserve.
        followRef.current?.chase();
      }
    }
    wasRunningRef.current = isRunning;
  }, [focusKey, isRunning]);

  useEffect(() => {
    if (scrollKey === previousScrollKeyRef.current) return;
    previousScrollKeyRef.current = scrollKey;
    followRef.current?.chase();
  }, [scrollKey]);

  return { scrollRef, prepareForPrepend };
}
