import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, info: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    this.setState({ info });
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ minHeight: '100vh', padding: 40, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="glass panel" style={{ maxWidth: 720, width: '100%' }}>
            <div className="panel-title" style={{ color: 'var(--danger)' }}>Something went wrong on this page</div>
            <p className="text-muted" style={{ fontSize: 14 }}>
              The page hit an unexpected error. The message below can help your administrator identify the cause.
            </p>
            <pre style={{ background: 'rgba(0,0,0,.3)', padding: 16, borderRadius: 8, fontSize: 12, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {this.state.error.message}
              {'\n\n'}
              {this.state.info && this.state.info.componentStack}
            </pre>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => { window.history.back(); }}
              style={{ marginTop: 8 }}
            >
              Go Back
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
