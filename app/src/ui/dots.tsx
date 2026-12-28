/** Fine dots that fill their parent. On Android the phone draws them (dots.android.tsx). */
import { useId } from 'react';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';

export function Dots({ step, radius, color }: { step: number; radius: number; color: string }) {
  // Pattern ids are shared by the whole page in a browser, and useId's colons don't work in url(#…).
  const id = `dots${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <Svg width="100%" height="100%">
      <Defs>
        <Pattern id={id} width={step} height={step} patternUnits="userSpaceOnUse">
          <Circle cx={step / 2} cy={step / 2} r={radius} fill={color} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}
