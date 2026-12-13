import { Component } from 'react'
import { Button } from './ui'

export class ErrorBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className='h-screen bg-background flex flex-col items-center justify-center p-8 gap-4'>
        <h1 className='text-xl font-bold text-accent'>CeroChat crashed</h1>
        <Button onClick={() => window.location.reload()}>Reload chat</Button>
      </div>
    )
  }
}
