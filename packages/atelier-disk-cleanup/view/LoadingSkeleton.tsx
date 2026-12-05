export function LoadingSkeleton({ label }: { label: string }) {
  return <div className="loading-skeleton" role="status" aria-label={label}><span/><span/><span/></div>
}
