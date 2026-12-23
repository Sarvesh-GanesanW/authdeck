import assert from 'node:assert/strict';
import { test } from 'node:test';

import { licenceParagraphs } from '../src/legal/paragraphs';

const RULE = '~'.repeat(70);

test('the licence text is shown as headings and paragraphs, with wrapped lines joined again', () => {
  const text = [
    'Third-party licences for AuthDeck\n\nWhat it is made with.',
    'What is included\n\nthing 1.0 (MIT)\nanother thing with a long name that goes on and on 2.0 (MIT)\nlast 3.0 (MIT)',
    'thing 1.0 (MIT)\n\nCopyright (c) Somebody who has quite a long name indeed and more\nPermission is hereby granted, free of charge, to any person obtaining a\n  copy of this software.\n\n1. A point.\n2. Another.',
  ].join(`\r\n\r\n${RULE}\r\n`);
  assert.deepEqual(licenceParagraphs(text), [
    { heading: false, text: 'What it is made with.' },
    { heading: true, text: 'What is included' },
    { heading: false, text: 'thing 1.0 (MIT)\nanother thing with a long name that goes on and on 2.0 (MIT)\nlast 3.0 (MIT)' },
    { heading: true, text: 'thing 1.0 (MIT)' },
    { heading: false, text: 'Copyright (c) Somebody who has quite a long name indeed and more Permission is hereby granted, free of charge, to any person obtaining a copy of this software.' },
    { heading: false, text: '1. A point.\n2. Another.' },
  ]);
});
