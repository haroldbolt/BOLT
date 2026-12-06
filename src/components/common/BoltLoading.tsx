export function BoltLoading({ message }: { message: string }) {
  return (
    <div className="bolt-loading" role="status">
      <span className="bolt-loading__badge" aria-hidden="true">
        <span className="bolt-loading__dog"><span className="bolt-loading__face" /></span>
      </span>
      <p>{message}</p>
    </div>
  );
}
