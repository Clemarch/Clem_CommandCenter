/**
 * V0.32 : une erreur dans un morceau d'interface ne fait plus tomber toute l'app.
 * Bouton flottant, bandeau, feuille : ils disparaissent seuls (et reviennent à l'écran suivant).
 * Écran principal : un message clair avec « Réessayer » et « Recharger », au lieu d'une page blanche.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props { children: ReactNode; name: string; screen?: boolean; resetKey?: unknown }
interface State { error: Error | null; key: unknown }

export class Guard extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> { return { error } }

  static getDerivedStateFromProps(p: Props, s: State): Partial<State> | null {
    // Changer d'écran efface l'erreur précédente
    return p.resetKey !== s.key ? { error: null, key: p.resetKey } : null
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[Cockpit] ${this.props.name} : ${error.message}`, info.componentStack)
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    if (!this.props.screen) return null
    return (
      <div className="safe-top px-5 pt-10" role="alert">
        <h1 className="text-[22px] font-bold">Cet écran a rencontré un problème</h1>
        <p className="mt-2 text-[15px] text-ink-2">Tes données ne sont pas touchées. Détail : {error.message}</p>
        <div className="mt-5 flex gap-2">
          <button className="rounded-xl bg-accent px-4 py-2.5 font-semibold text-accent-ink" onClick={() => this.setState({ error: null })}>Réessayer</button>
          <button className="rounded-xl bg-bg-2 px-4 py-2.5 font-semibold" onClick={() => location.reload()}>Recharger l’app</button>
        </div>
      </div>
    )
  }
}
