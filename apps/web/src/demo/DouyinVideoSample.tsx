import movieUrl from './douyin-moon.mp4';
import posterUrl from './douyin-moon-poster.jpg';

const shots = [
  {
    caption: '近景 · 月面的纹理',
    narration: '调暗一点，月面就有了明暗和纹理。',
    prompt: '暖金月面特写，保持月面纹理清晰，云层从左向右滑过。',
  },
  {
    caption: '远景 · 月升的方向',
    narration: '把镜头拉远，让山脊交代月亮的位置。',
    prompt: '远景，深蓝色夜空下的山脊剪影，月亮从山后慢慢升起。',
  },
];

export default function DouyinVideoSample() {
  return (
    <section className="douyin-panel" aria-label="视频制作演示">
      <h3>月升时的两个景别</h3>
      <p className="form-note">
        这段 9 秒样片使用模拟方舟片段，在 Tattoo
        中合成了口播和字幕。自托管版可用自己的文章和视频模型制作。
      </p>
      <div className="douyin-sample-layout">
        <div className="douyin-preview">
          <video
            aria-label="月升时的两个景别样片"
            controls
            playsInline
            preload="metadata"
            poster={posterUrl}
            src={movieUrl}
          />
          <a className="douyin-download" href={movieUrl} download="月升时的两个景别-演示样片.mp4">
            下载样片 MP4
          </a>
        </div>
        <section aria-label="样片定稿分镜">
          <h4>定稿分镜</h4>
          <ol>
            {shots.map((shot) => (
              <li key={shot.caption}>
                <strong>{shot.caption}</strong>
                <p aria-label="口播稿">“{shot.narration}”</p>
                <p className="form-note" aria-label="画面描述">
                  {shot.prompt}
                </p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </section>
  );
}
