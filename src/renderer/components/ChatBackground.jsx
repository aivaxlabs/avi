export function ChatBackground({ url, blendMode, opacity, fit, position }) {
  return (
    <div
      className="chat-background-image"
      style={{
        backgroundImage: `url(${JSON.stringify(url)})`,
        backgroundSize: fit === 'fit' ? 'contain' : fit === 'none' ? 'auto' : undefined,
        backgroundRepeat: fit === 'none' ? 'repeat' : undefined,
        backgroundPosition: position === 'left' || position === 'right' ? `${position} center` : undefined,
        mixBlendMode: blendMode,
        opacity,
      }}
      aria-hidden="true"
    />
  );
}
