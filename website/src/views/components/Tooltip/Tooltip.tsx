import React from 'react';
import Tippy, { TippyProps, TippySingleton, TippySingletonProps } from '@tippy.js/react';

import { isIOS } from 'bootstrapping/browser';

import 'styles/tippy/tippy.css';

const DEFAULT_PROPS = { arrow: false, duration: 150, maxWidth: 280 };

export type Props = Omit<TippyProps, 'plugins'>;
const Tooltip: React.FC<Props> = (props) => {
  // Clone the props to make it extensible
  const tippyProps = { ...DEFAULT_PROPS, ...props };

  // HACK: Emulate Android tooltip behavior (hold to show tooltip, tap to
  // activate click) on iOS
  if (tippyProps.touch === 'hold' && isIOS) {
    tippyProps.trigger = 'focus';
  }

  return <Tippy {...tippyProps} />;
};

export type TooltipGroupProps = Omit<TippySingletonProps, 'plugins'>;
const TooltipGroup: React.FC<TooltipGroupProps> = (props) => {
  const singletonProps = {
    ...DEFAULT_PROPS,
    ...props,
  };

  return <TippySingleton {...singletonProps} />;
};

export default Tooltip;
export { TooltipGroup };
