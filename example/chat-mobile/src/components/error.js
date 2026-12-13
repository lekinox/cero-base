import { Component } from 'react'
import { View, Text } from 'react-native'
import { styles, colors } from '../styles'

export class ErrorBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, padding: 32, paddingTop: 64 }}>
        <Text style={styles.title}>CeroChat crashed</Text>
        <Text style={styles.muted}>Restart the app to reopen chat.</Text>
      </View>
    )
  }
}
