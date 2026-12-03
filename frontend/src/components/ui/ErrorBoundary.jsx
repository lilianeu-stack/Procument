import { Component } from 'react';

// A render exception must never leave the administrator with a blank screen.
// The underlying bug is fixed separately; this boundary keeps any future data
// shape problem visible and recoverable.
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Page render failed:', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-6 text-sm text-red-900">
      <h2 className="text-base font-extrabold">This page could not be displayed.</h2>
      <p className="mt-2">The error was caught before the screen became blank. Retry the page, or sign out and sign in again.</p>
      <div className="mt-4 flex gap-2">
        <button onClick={() => { this.setState({ error: null }); this.props.onRetry?.(); }} className="rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-900">Retry</button>
        {this.props.onLogout && <button onClick={this.props.onLogout} className="rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-900">Sign out</button>}
      </div>
    </div>;
  }
}
