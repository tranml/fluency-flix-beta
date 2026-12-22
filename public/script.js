$(".jump").on("click", function () {
  const $player = $(".player");
  const video = $player.find("video");

  video[0].currentTime = Number($(this).data("timestamp"));
  //   $video.play();
});
