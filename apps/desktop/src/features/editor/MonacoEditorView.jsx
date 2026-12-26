import React, { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

// Local bundled workers — zero CDN requests, preserves strict CSP.
if (typeof self !== 'undefined' && !self.MonacoEnvironment) {
  self.MonacoEnvironment = {
    getWorker(_moduleId, label) {
      if (label === 'json') return new jsonWorker();
      if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
      if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
      if (label === 'typescript' || label === 'javascript') return new tsWorker();
      return new editorWorker();
    },
  };
}

function getOrCreateModel(pathKey, value, language) {
  const uri = monaco.Uri.parse(`nexus://workspace/${pathKey}`);
  const existing = monaco.editor.getModel(uri);
  if (existing) {
    if (existing.getValue() !== value) {
      existing.setValue(value);
    }
    if (existing.getLanguageId() !== language) {
      monaco.editor.setModelLanguage(existing, language);
    }
    return existing;
  }
  return monaco.editor.createModel(value, language, uri);
}

export function MonacoEditorView({
  tab,
  diffView,
  theme = 'dark',
  fontSize = 13,
  tabSize = 2,
  wordWrap = 'off',
  onChange,
  onSave,
  onCursorChange,
}) {
  const containerRef = useRef(null);
  const editorRef = useRef(null);
  const diffEditorRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorRef = useRef(onCursorChange);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorRef.current = onCursorChange;

  useEffect(() => {
    monaco.editor.setTheme(theme === 'light' ? 'vs' : 'vs-dark');
  }, [theme]);

  // Dispose unused models when unmounted or switching mode
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    if (diffView) {
      editorRef.current?.dispose();
      editorRef.current = null;

      const diffEditor = monaco.editor.createDiffEditor(container, {
        readOnly: true,
        automaticLayout: true,
        fontSize,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        renderSideBySide: true,
      });
      diffEditorRef.current = diffEditor;

      const origModel = monaco.editor.createModel(
        diffView.originalContent ?? '',
        diffView.language ?? 'plaintext',
      );
      const modModel = monaco.editor.createModel(
        diffView.modifiedContent ?? '',
        diffView.language ?? 'plaintext',
      );
      diffEditor.setModel({ original: origModel, modified: modModel });

      return () => {
        diffEditor.dispose();
        origModel.dispose();
        modModel.dispose();
        diffEditorRef.current = null;
      };
    }

    diffEditorRef.current?.dispose();
    diffEditorRef.current = null;

    if (!tab) return undefined;

    const editor = monaco.editor.create(container, {
      automaticLayout: true,
      fontSize,
      tabSize,
      wordWrap,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      folding: true,
      lineNumbers: 'on',
      renderWhitespace: 'selection',
    });
    editorRef.current = editor;

    const model = getOrCreateModel(tab.path, tab.content, tab.language);
    editor.setModel(model);

    const changeSub = model.onDidChangeContent(() => {
      onChangeRef.current?.(tab.path, model.getValue());
    });
    const cursorSub = editor.onDidChangeCursorPosition((e) => {
      onCursorRef.current?.({
        lineNumber: e.position.lineNumber,
        column: e.position.column,
      });
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current?.(tab.path);
    });

    return () => {
      changeSub.dispose();
      cursorSub.dispose();
      editor.dispose();
      editorRef.current = null;
    };
  }, [diffView?.path, tab?.path]);

  // Update model content on external reload without recreating editor instance
  useEffect(() => {
    if (!tab || diffView || !editorRef.current) return;
    const model = editorRef.current.getModel();
    if (model && model.getValue() !== tab.content) {
      model.setValue(tab.content);
    }
  }, [tab?.content, diffView]);

  // Sync dynamic editor options
  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize, tabSize, wordWrap });
  }, [fontSize, tabSize, wordWrap]);

  return <div ref={containerRef} className="h-full w-full" data-testid="monaco-container" />;
}
