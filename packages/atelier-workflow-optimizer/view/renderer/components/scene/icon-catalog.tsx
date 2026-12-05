import { icons, type LucideIcon, type LucideProps } from 'lucide-react'

export function CatalogIcon({ name, fallback: Fallback, ...rest }: LucideProps & { name: string; fallback: LucideIcon }) {
  const Icon = name in icons ? icons[name as keyof typeof icons] : Fallback
  return <Icon {...rest}/>
}
