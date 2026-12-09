import { createRoot, createSignal } from "@barineco/basalt-reactive";
import { mountDomProjection } from "@barineco/basalt-dom";

const Counter = () => {
  const [count, setCount] = createSignal(0);
  return (
    <div id="app">
      <span id="count">{count()}</span>
      <button id="inc" onClick={() => setCount(count() + 1)}>+1</button>
    </div>
  );
};

createRoot(() => {
  mountDomProjection({ document });
  document.body.appendChild(<Counter /> as Node);
});
