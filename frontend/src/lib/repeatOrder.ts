interface Ending {
  numbers: number[];
  end: number;
}

export function repeatOrder(measures: Element[]): number[] {
  const starts: number[] = [];
  const ranges = new Map<number, { close: number; end: number; times: number }>();
  const endings = new Map<number, Ending>();
  let implicitStart = 0;
  let endingStart: number | undefined;

  measures.forEach((measure, index) => {
    const bars = Array.from(measure.children).filter((child) => child.localName === "barline");
    for (const bar of bars) {
      for (const mark of Array.from(bar.children)) {
        if (mark.localName === "repeat") {
          if (mark.getAttribute("direction") === "forward") starts.push(index);
          if (mark.getAttribute("direction") === "backward") {
            const start = starts.pop() ?? implicitStart;
            const times = parseInt(mark.getAttribute("times") ?? "", 10);
            ranges.set(start, { close: index, end: index, times: Number.isFinite(times) ? Math.max(1, Math.min(8, times)) : 2 });
            implicitStart = index + 1;
          }
        }
        if (mark.localName !== "ending") continue;
        if (mark.getAttribute("type") === "start") {
          if (endingStart !== undefined) endings.get(endingStart)!.end = index - 1;
          endingStart = index;
          const numbers = (mark.getAttribute("number")?.match(/\d+/g) ?? []).map(Number);
          endings.set(index, { numbers, end: measures.length - 1 });
        } else if (endingStart !== undefined) {
          endings.get(endingStart)!.end = index;
          endingStart = undefined;
        }
      }
    }
  });

  for (const range of ranges.values()) {
    // A second ending normally sits after the backward repeat in the first ending.
    const firstEnding = [...endings].some(([start, ending]) => start <= range.close && ending.end === range.close);
    if (!firstEnding) continue;
    while (endings.has(range.end + 1)) range.end = endings.get(range.end + 1)!.end;
  }

  const order: number[] = [];
  function visit(start: number, end: number, pass: number, depth: number, skipRepeat?: number) {
    for (let index = start; index <= end && order.length < 20000; index++) {
      const ending = endings.get(index);
      if (ending?.numbers.length && !ending.numbers.includes(pass)) {
        index = ending.end;
        continue;
      }
      const repeat = ranges.get(index);
      if (index !== skipRepeat && repeat && repeat.end <= end && depth < 8) {
        for (let turn = 1; turn <= repeat.times; turn++) visit(index, repeat.end, turn, depth + 1, index);
        index = repeat.end;
      } else {
        order.push(index);
      }
    }
  }

  visit(0, measures.length - 1, 1, 0);
  return order;
}
