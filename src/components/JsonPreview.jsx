import React from 'react';
import hljs from 'highlight.js/lib/core';
import json from 'highlight.js/lib/languages/json';
hljs.registerLanguage('json',json);
export default function JsonPreview({value}) {
 const html=hljs.highlight(JSON.stringify(value,null,2),{language:'json'}).value;
 return <pre className="json-preview"><code className="hljs" dangerouslySetInnerHTML={{__html:html}} /></pre>;
}
