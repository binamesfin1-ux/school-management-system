import appIcon from '../assets/logo.png';

export default function BrandMark({ size = 20, alt = 'EduOS One', className = '', fill = false, style = {} }) {
  return (
    <img
      src={appIcon}
      alt={alt}
      className={className}
      style={
        fill
          ? { width: '100%', height: '100%', objectFit: 'contain', ...style }
          : { width: size, height: size, objectFit: 'contain', display: 'block', flexShrink: 0, borderRadius: 6, ...style }
      }
    />
  );
}