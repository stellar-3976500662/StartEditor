import React from 'react';

import logoUrl from './start-editor-logo.svg';

const StartEditorLogo = ({className, alt}) => (
    <img
        className={className}
        src={logoUrl}
        alt={alt || 'Start Editor'}
        draggable={false}
    />
);

export default StartEditorLogo;
