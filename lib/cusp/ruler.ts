/** Label placement for the app's millisecond ruler (TimingRuler). */

/**
 * Places each label below the rule in the first lane where it clears every label already there (with a small gap),
 * in time order, from the labels' measured boxes. Pure, so it is tested without a browser.
 */
export function rulerLanes(boxes: { left: number; right: number }[], gap = 10): number[] {
  const lanes: { left: number; right: number }[][] = [];
  return boxes.map((b) => {
    let lane = lanes.findIndex((row) => row.every((o) => b.left >= o.right + gap || b.right + gap <= o.left));
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane]!.push({ left: b.left, right: b.right });
    return lane;
  });
}
