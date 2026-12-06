import { useEffect, useRef, useState } from 'react';
import { PanelResizer } from './PanelResizer.jsx';

const widthProperty = '--file-list-width';

export function FileListResizer({ controls }) {
  const anchor = useRef(null);
  const [widths, setWidths] = useState({ value: 0, min: 0, max: 0 });

  useEffect(() => {
    const list = document.getElementById(controls);
    const split = anchor.current.parentElement;
    const observer = new ResizeObserver(() => {
      const total = split.clientWidth;
      const value = Math.round(list.getBoundingClientRect().width);
      const min = Math.round(Math.min(180, total * .4));
      const max = Math.round(total * .6);
      setWidths((current) => current.value === value && current.min === min && current.max === max
        ? current : { value, min, max });
    });
    observer.observe(split);
    observer.observe(list);
    return () => observer.disconnect();
  }, [controls]);

  return (
    <div className="file-list-resizer" ref={anchor}>
      <PanelResizer
        label="Resize file list"
        controls={controls}
        {...widths}
        direction={1}
        cssVariable={widthProperty}
        containerSelector=".file-browser-split"
        onChange={(value) => {
          anchor.current.parentElement.style.setProperty(widthProperty, `${value}px`);
          setWidths((current) => ({ ...current, value }));
        }}
      />
    </div>
  );
}
