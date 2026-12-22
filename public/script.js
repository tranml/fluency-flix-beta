$(".play-clip").on("click", function () {
  const $player = $(".player");
  const $video = $player.find("video");

  const start = Number($(this).data("start"));
  const end = Number($(this).data("end"));

  $video.off(".range");

  $video[0].currentTime = start;
  $video[0].play();

  $video.on("timeupdate.range", function () {
    if ($video[0].currentTime >= end) {
      $video[0].pause();
      $video.off(".range");
      //   $video[0].currentTime = start;
    }
  });
});
